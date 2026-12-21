import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import {
  createUserMessage,
  isStoppedBySiblingRejection,
  isTurnEndedForMessage,
  REJECT_MESSAGE,
  SIBLING_NOT_RUN_MESSAGE,
  SIBLING_STOPPED_MESSAGE,
  USER_STOPPED_RUNNING_TOOL_RESULT,
  TURN_ENDED_FOR_MESSAGE_TOOL_RESULT,
  withMemoryCorrectionHint,
} from 'src/utils/messages.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { findToolByName, type Tools, type ToolUseContext } from '../../Tool.js'
import type { AssistantMessage, Message } from '../../types/message.js'
import { createChildAbortController } from '../../utils/abortController.js'
import { logError } from '../../utils/log.js'
import { formatUnknownToolError } from '../../utils/toolName.js'
import {
  buildSameTurnToolUses,
  createToolExecutionGate,
  getMaxToolUseConcurrency,
  type PrecedingToolUse,
} from './toolOrchestration.js'
import { runToolUse } from './toolExecution.js'

type MessageUpdate = {
  message?: Message
  newContext?: ToolUseContext
}

type ToolStatus = 'queued' | 'executing' | 'completed' | 'yielded'

type TrackedTool = {
  id: string
  block: ToolUseBlock
  assistantMessage: AssistantMessage
  status: ToolStatus
  isConcurrencySafe: boolean
  promise?: Promise<void>
  results?: Message[]
  // Progress messages are stored separately and yielded immediately
  pendingProgress: Message[]
  contextModifiers?: Array<(context: ToolUseContext) => ToolUseContext>
  modifiersApplied?: boolean
}

/**
 * Executes tools as they stream in with concurrency control.
 * - Concurrent-safe tools can execute in parallel with other concurrent-safe tools
 * - Non-concurrent tools must execute alone (exclusive access)
 * - Results are buffered and emitted in the order tools were received
 */
export class StreamingToolExecutor {
  private tools: TrackedTool[] = []
  private toolUseContext: ToolUseContext
  // Child of toolUseContext.abortController. discard() fires it so in-flight
  // subprocesses die immediately instead of running to completion.
  // Aborting this does NOT abort the parent — query.ts won't end the turn.
  private discardAbortController: AbortController
  private discarded = false
  private acquireToolExecution = createToolExecutionGate()
  // Signal to wake up getRemainingResults when progress is available
  private progressAvailableResolve?: () => void

  constructor(
    private readonly toolDefinitions: Tools,
    private readonly canUseTool: CanUseToolFn,
    toolUseContext: ToolUseContext,
  ) {
    this.toolUseContext = toolUseContext
    this.discardAbortController = createChildAbortController(
      toolUseContext.abortController,
    )
  }

  /**
   * Discards all pending and in-progress tools. Called when streaming fallback
   * occurs and results from the failed attempt should be abandoned.
   * Queued tools won't start, and in-progress tools will receive synthetic errors.
   */
  discard(
    reason: 'streaming_fallback' | 'iteration_cleanup' = 'streaming_fallback',
  ): void {
    this.discarded = true
    // Kill in-flight tools (Bash subprocesses listen to this signal) so their
    // side effects stop now — the fallback retry may re-issue the same tool
    // call, and letting the first run finish in the background risks mutating
    // commands executing twice. The per-tool child controllers' abort
    // listeners exclude the 'streaming_fallback' reason (and check
    // this.discarded, set above), so this abort never bubbles up to the
    // query controller — the turn itself is not ended.
    this.discardAbortController.abort(reason)

    // Release the in-progress marks this executor took. Normally ids are
    // cleared in getCompletedResults, but that returns early once discarded,
    // and the fallback retry re-requests the turn — the model comes back with
    // NEW tool_use_ids (query.ts clears assistantMessages/toolUseBlocks), so
    // these ids are never seen again and would pin the REPL's "tools running"
    // state for the rest of the session. executeTool's own discarded check
    // keeps queued tools from re-adding after this runs.
    for (const tool of this.tools) {
      if (tool.status === 'executing' || tool.status === 'completed') {
        markToolUseAsComplete(this.toolUseContext, tool.id)
      }
    }
    this.toolUseContext.setHasInterruptibleToolInProgress?.(false)
    if (this.progressAvailableResolve) {
      this.progressAvailableResolve()
      this.progressAvailableResolve = undefined
    }
  }

  /**
   * Add a tool to the execution queue. Will start executing immediately if conditions allow.
   */
  addTool(block: ToolUseBlock, assistantMessage: AssistantMessage): void {
    const toolDefinition = findToolByName(this.toolDefinitions, block.name)
    if (!toolDefinition) {
      const unknownToolError = formatUnknownToolError(
        block.name,
        this.toolDefinitions,
      )
      this.tools.push({
        id: block.id,
        block,
        assistantMessage,
        status: 'completed',
        isConcurrencySafe: true,
        pendingProgress: [],
        results: [
          createUserMessage({
            content: [
              {
                type: 'tool_result',
                content: `<tool_use_error>${unknownToolError}</tool_use_error>`,
                is_error: true,
                tool_use_id: block.id,
              },
            ],
            toolUseResult: unknownToolError,
            sourceToolAssistantUUID: assistantMessage.uuid,
          }),
        ],
      })
      return
    }

    const parsedInput = toolDefinition.inputSchema.safeParse(block.input)
    const isConcurrencySafe = parsedInput?.success
      ? (() => {
          try {
            return Boolean(toolDefinition.isConcurrencySafe(parsedInput.data))
          } catch {
            return false
          }
        })()
      : false
    this.tools.push({
      id: block.id,
      block,
      assistantMessage,
      status: 'queued',
      isConcurrencySafe,
      pendingProgress: [],
    })

    void this.processQueue()
  }

  /**
   * Check if a tool can execute based on current concurrency state.
   * Mirrors runToolsConcurrently's cap (toolOrchestration.ts) so both
   * execution paths bound how many concurrency-safe tools run at once —
   * without this, a model emitting dozens of concurrent-safe tool_use
   * blocks in one turn would start them all simultaneously.
   */
  private canExecuteTool(isConcurrencySafe: boolean): boolean {
    const executingTools = this.tools.filter(t => t.status === 'executing')
    if (executingTools.length === 0) {
      return true
    }
    return (
      isConcurrencySafe &&
      executingTools.every(t => t.isConcurrencySafe) &&
      executingTools.length < getMaxToolUseConcurrency()
    )
  }

  /**
   * Process the queue, starting tools when concurrency conditions allow
   */
  private async processQueue(): Promise<void> {
    for (const tool of this.tools) {
      if (tool.status !== 'queued') continue

      if (this.canExecuteTool(tool.isConcurrencySafe)) {
        await this.executeTool(tool)
      } else {
        // Can't execute this tool yet, and since we need to maintain order for non-concurrent tools, stop here
        if (!tool.isConcurrencySafe) break
      }
    }
  }

  private createSyntheticErrorMessage(
    toolUseId: string,
    reason: 'user_interrupted' | 'streaming_fallback',
    assistantMessage: AssistantMessage,
    started = false,
  ): Message {
    // For user interruptions (ESC to reject), use REJECT_MESSAGE so the UI shows
    // "User rejected edit" instead of "Error editing file"
    if (reason === 'user_interrupted') {
      // Send-now ended the turn to deliver the user's next message: not a
      // rejection, so don't tell the model to stop and wait.
      const stoppedBySibling = isStoppedBySiblingRejection(this.toolUseContext.abortController.signal)
      if (isTurnEndedForMessage(this.toolUseContext.abortController.signal) || stoppedBySibling) {
        const text = stoppedBySibling
          ? started ? SIBLING_STOPPED_MESSAGE : SIBLING_NOT_RUN_MESSAGE
          : TURN_ENDED_FOR_MESSAGE_TOOL_RESULT
        return createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: text,
              is_error: true,
              tool_use_id: toolUseId,
            },
          ],
          toolUseResult: text,
          toolDenialKind: 'cancelled',
          sourceToolAssistantUUID: assistantMessage.uuid,
        })
      }
      // A call that had already started was stopped, not refused: saying it
      // was rejected can make the model redo work that already happened.
      if (started) {
        return createUserMessage({
          content: [
            {
              type: 'tool_result',
              content: USER_STOPPED_RUNNING_TOOL_RESULT,
              is_error: true,
              tool_use_id: toolUseId,
            },
          ],
          toolUseResult: USER_STOPPED_RUNNING_TOOL_RESULT,
          toolDenialKind: 'interrupted',
          sourceToolAssistantUUID: assistantMessage.uuid,
        })
      }
      return createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: withMemoryCorrectionHint(REJECT_MESSAGE),
            is_error: true,
            tool_use_id: toolUseId,
          },
        ],
        toolUseResult: 'User rejected tool use',
        toolDenialKind: 'interrupted',
        sourceToolAssistantUUID: assistantMessage.uuid,
      })
    }
    return createUserMessage({
      content: [
        {
          type: 'tool_result',
          content:
            '<tool_use_error>Error: Streaming fallback - tool execution discarded</tool_use_error>',
          is_error: true,
          tool_use_id: toolUseId,
        },
      ],
      toolUseResult: 'Streaming fallback - tool execution discarded',
      sourceToolAssistantUUID: assistantMessage.uuid,
    })
  }

  /**
   * Determine why a tool should be cancelled.
   */
  private getAbortReason(
    tool: TrackedTool,
  ): 'user_interrupted' | 'streaming_fallback' | null {
    if (this.discarded) {
      return 'streaming_fallback'
    }
    if (this.toolUseContext.abortController.signal.aborted) {
      // 'interrupt' means the user typed a new message while tools were
      // running. Only cancel tools whose interruptBehavior is 'cancel';
      // 'block' tools shouldn't reach here (abort isn't fired).
      if (this.toolUseContext.abortController.signal.reason === 'interrupt') {
        return this.getToolInterruptBehavior(tool) === 'cancel'
          ? 'user_interrupted'
          : null
      }
      return 'user_interrupted'
    }
    return null
  }

  private getToolInterruptBehavior(tool: TrackedTool): 'cancel' | 'block' {
    const definition = findToolByName(this.toolDefinitions, tool.block.name)
    if (!definition?.interruptBehavior) return 'block'
    try {
      return definition.interruptBehavior()
    } catch {
      return 'block'
    }
  }

  private updateInterruptibleState(): void {
    const executing = this.tools.filter(t => t.status === 'executing')
    this.toolUseContext.setHasInterruptibleToolInProgress?.(
      executing.length > 0 &&
        executing.every(t => this.getToolInterruptBehavior(t) === 'cancel'),
    )
  }

  /**
   * Apply context modifiers from completed tools, mirroring runTools
   * semantics: modifiers apply in block order, and a tool's modifiers only
   * apply once every earlier tool has finished — so the context later tools
   * see is deterministic regardless of concurrent completion order. Runs
   * synchronously at tool completion, before processQueue can start the next
   * non-concurrency-safe tool, which therefore always sees the updated context.
   */
  private applyPendingContextModifiers(): void {
    for (const tool of this.tools) {
      if (tool.status === 'queued' || tool.status === 'executing') break
      if (tool.modifiersApplied) continue
      tool.modifiersApplied = true
      for (const modifier of tool.contextModifiers ?? []) {
        this.toolUseContext = modifier(this.toolUseContext)
      }
    }
  }

  /**
   * Tool uses this turn that were received before `tool`, rebuilt as assistant
   * messages for the auto mode classifier so it sees the rest of a parallel
   * batch. Ordering is by arrival, not completion — that is what makes each
   * call's prompt an extension of the previous one's rather than a reshuffle,
   * which is what keeps the shared conversation prefix cacheable.
   *
   * A TrackedTool already carries its own `block`/`assistantMessage` pairing,
   * so unlike runTools this doesn't need to resolve it.
   */
  private buildSameTurnToolUses(
    tool: TrackedTool,
  ): AssistantMessage[] | undefined {
    const preceding: PrecedingToolUse[] = []
    for (const other of this.tools) {
      if (other === tool) break
      preceding.push(other)
    }
    return buildSameTurnToolUses(preceding)
  }

  /**
   * Execute a tool and collect its results
   */
  private async executeTool(tool: TrackedTool): Promise<void> {
    // processQueue runs from each tool's promise.finally, which can fire after
    // discard(). Starting here would re-add the in-progress mark discard()
    // just released, and the result is unreachable anyway — both result
    // getters return early once discarded. Makes good on discard()'s own
    // contract that queued tools won't start.
    if (this.discarded) {
      return
    }
    tool.status = 'executing'
    this.toolUseContext.setInProgressToolUseIDs(prev =>
      new Set(prev).add(tool.id),
    )
    this.updateInterruptibleState()

    const messages: Message[] = []
    const contextModifiers: Array<(context: ToolUseContext) => ToolUseContext> =
      []

    const collectResults = async () => {
      // If already aborted (by error or user), generate synthetic error block instead of running the tool
      const initialAbortReason = this.getAbortReason(tool)
      if (initialAbortReason) {
        messages.push(
          this.createSyntheticErrorMessage(
            tool.id,
            initialAbortReason,
            tool.assistantMessage,
          ),
        )
        tool.results = messages
        tool.contextModifiers = contextModifiers
        tool.status = 'completed'
        this.updateInterruptibleState()
        this.applyPendingContextModifiers()
        return
      }

      // Per-tool child controller. Lets discard() kill running subprocesses
      // (Bash spawns listen to this signal). Permission-dialog rejection also aborts this controller
      // (PermissionContext.ts cancelAndAbort) — that abort must bubble up to
      // the query controller so the query loop's post-tool abort check ends
      // the turn. Without bubble-up, ExitPlanMode "clear context + auto"
      // sends REJECT_MESSAGE to the model instead of aborting (#21056 regression).
      const toolAbortController = createChildAbortController(
        this.discardAbortController,
      )
      toolAbortController.signal.addEventListener(
        'abort',
        () => {
          if (
            toolAbortController.signal.reason !== 'streaming_fallback' &&
            !this.toolUseContext.abortController.signal.aborted &&
            !this.discarded
          ) {
            this.toolUseContext.abortController.abort(
              toolAbortController.signal.reason,
            )
          }
        },
        { once: true },
      )

      const generator = runToolUse(
        tool.block,
        tool.assistantMessage,
        this.canUseTool,
        {
          ...this.toolUseContext,
          abortController: toolAbortController,
          acquireToolExecution: this.acquireToolExecution,
          sameTurnToolUses: this.buildSameTurnToolUses(tool),
        },
      )

      // A tool that already produced its result gets no extra synthetic
      // cancellation result on top of it: one tool_use id, one tool_result.
      let hasToolResult = false

      try {
        for await (const update of generator) {
          const isToolResult =
            update.message.type === 'user' &&
            Array.isArray(update.message.message.content) &&
            update.message.message.content.some(_ => _.type === 'tool_result')
          const isPermissionRejection =
            isToolResult &&
            update.message.type === 'user' &&
            (update.message.toolDenialKind === 'user-rejected' ||
              update.message.toolDenialKind === 'cancelled')
          // A permission rejection aborts before yielding its authoritative result.
          const abortReason = this.getAbortReason(tool)
          if (
            abortReason &&
            !hasToolResult &&
            (abortReason === 'streaming_fallback' || !isPermissionRejection)
          ) {
            messages.push(
              this.createSyntheticErrorMessage(
                tool.id,
                abortReason,
                tool.assistantMessage,
                true,
              ),
            )
            break
          }

          if (isToolResult) hasToolResult = true

          if (update.message) {
            // Progress messages go to pendingProgress for immediate yielding
            if (update.message.type === 'progress') {
              tool.pendingProgress.push(update.message)
              // Signal that progress is available
              if (this.progressAvailableResolve) {
                this.progressAvailableResolve()
                this.progressAvailableResolve = undefined
              }
            } else {
              messages.push(update.message)
            }
          }
          if (update.contextModifier) {
            contextModifiers.push(update.contextModifier.modifyContext)
          }
        }
      } catch (error) {
        logError(error)
        if (!hasToolResult && !this.discarded) {
          const errMsg =
            error instanceof Error ? error.message : String(error)
          messages.push(
            createUserMessage({
              content: [
                {
                  type: 'tool_result',
                  content: `<tool_use_error>${errMsg}</tool_use_error>`,
                  is_error: true,
                  tool_use_id: tool.id,
                },
              ],
              toolUseResult: errMsg,
              sourceToolAssistantUUID: tool.assistantMessage.uuid,
            }),
          )
        }
      } finally {
        tool.results = messages
        tool.contextModifiers = contextModifiers
        tool.status = 'completed'
        if (!this.discarded) {
          this.updateInterruptibleState()
          this.applyPendingContextModifiers()
        }
      }
    }

    const promise = collectResults()
    tool.promise = promise

    // Process more queue when done
    void promise
      .finally(() => {
        void this.processQueue()
      })
      .catch(error => logError(error))
  }

  /**
   * Get any completed results that haven't been yielded yet (non-blocking)
   * Maintains order where necessary
   * Also yields any pending progress messages immediately
   */
  *getCompletedResults(): Generator<MessageUpdate, void> {
    if (this.discarded) {
      return
    }

    for (const tool of this.tools) {
      // Always yield pending progress messages immediately, regardless of tool status
      while (tool.pendingProgress.length > 0) {
        const progressMessage = tool.pendingProgress.shift()!
        yield { message: progressMessage, newContext: this.toolUseContext }
      }

      if (tool.status === 'yielded') {
        continue
      }

      if (tool.status === 'completed' && tool.results) {
        tool.status = 'yielded'
        markToolUseAsComplete(this.toolUseContext, tool.id)

        for (const message of tool.results) {
          yield { message, newContext: this.toolUseContext }
        }
      } else if (tool.status === 'executing' && !tool.isConcurrencySafe) {
        break
      }
    }
  }

  /**
   * Check if any tool has pending progress messages
   */
  private hasPendingProgress(): boolean {
    return this.tools.some(t => t.pendingProgress.length > 0)
  }

  /**
   * Wait for remaining tools and yield their results as they complete
   * Also yields progress messages as they become available
   */
  async *getRemainingResults(): AsyncGenerator<MessageUpdate, void> {
    if (this.discarded) {
      return
    }

    while (this.hasUnfinishedTools()) {
      if (this.discarded) {
        return
      }
      await this.processQueue()
      if (this.discarded) {
        return
      }

      let yieldedAny = false
      for (const result of this.getCompletedResults()) {
        yieldedAny = true
        yield result
      }

      if (this.discarded) {
        return
      }

      // If we still have executing tools but nothing was yielded, wait for any
      // to complete OR for progress to become available. Keyed on what was
      // yielded, not on a 'completed' status: a completed tool queued behind an
      // executing exclusive tool can't be yielded yet, and looping without
      // awaiting real work would starve the event loop that tool runs on.
      if (
        this.hasExecutingTools() &&
        !yieldedAny &&
        !this.hasPendingProgress()
      ) {
        const executingPromises = this.tools
          .filter(t => t.status === 'executing' && t.promise)
          .map(t => t.promise!)

        // Also wait for progress to become available
        const progressPromise = new Promise<void>(resolve => {
          this.progressAvailableResolve = resolve
        })

        if (executingPromises.length > 0) {
          await Promise.race([...executingPromises, progressPromise])
        }
      }
    }

    for (const result of this.getCompletedResults()) {
      yield result
    }
  }

  /**
   * Check if there are any tools still executing
   */
  private hasExecutingTools(): boolean {
    return this.tools.some(t => t.status === 'executing')
  }

  /**
   * Check if there are any unfinished tools
   */
  private hasUnfinishedTools(): boolean {
    return this.tools.some(t => t.status !== 'yielded')
  }

  /**
   * Get the current tool use context (may have been modified by context modifiers)
   */
  getUpdatedContext(): ToolUseContext {
    return this.toolUseContext
  }
}

function markToolUseAsComplete(
  toolUseContext: ToolUseContext,
  toolUseID: string,
) {
  toolUseContext.setInProgressToolUseIDs(prev => {
    const next = new Set(prev)
    next.delete(toolUseID)
    return next
  })
}
