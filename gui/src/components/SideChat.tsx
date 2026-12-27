import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { useAgent } from "../agent/useAgent"
import { commandCardFor } from "../agent/commandCards"
import type { ImageBlock } from "../agent/protocol"
import type { ProjectInfo } from "../api"
import { useEvent } from "../hooks/useEvent"
import { useCodingFocusMode, useThinkingDisplay } from "../hooks/useCodingFocusMode"
import { useElementHeight } from "../hooks/usePaneHelpers"
import { openSideChatWith, retrySideChat, sideChatQuote, sideChatsVersion, subscribeSideChats, takeSideChatQuote, type AttachmentDraft, type SideChatHost, type StartingSideChat } from "../lib/sideChats"
import type { AppSettings } from "../types"
import { Composer } from "./Composer"
import { ElicitationCard } from "./ElicitationCard"
import { MessageList } from "./MessageList"
import { PermissionCard } from "./PermissionCard"
import { QueuedMessages } from "./QueuedMessages"

const noop = () => {}

// One side chat: a session of its own that starts from its parent's conversation and works in the same folder.
export function SideChat({ id, title, host, settings, projects, visible, focusKey, starting, readOnly, error, onAddToPrompt }: {
  id: string
  title: string
  host: SideChatHost
  settings: AppSettings
  projects: ProjectInfo[]
  visible: boolean
  focusKey: number
  // Set until its session is there; the composer already takes text and holds what is sent.
  starting?: StartingSideChat
  // It cannot change files, because the main session has moved to a worktree.
  readOnly?: boolean
  // Why its last rename or close failed.
  error?: string
  // Puts text from this side chat in the main session's composer.
  onAddToPrompt: (text: string) => void
}) {
  const { cwd } = host
  const personalMode = projects.some((project) => project.kind === "personal" && project.path === cwd)
  const [runtimeId] = useState(() => crypto.randomUUID())
  const {
    state, request, sendMessage, interrupt, answerPermission, answerElicitation, loadEarlier, setModel, setPermissionMode, setEffort,
    reloadCommands, removeQueued, moveQueued, steerQueued, setQueuePaused, runQueued, stopTask, notify, addCommandCard, afterContextRefresh,
  } = useAgent({
    cwd,
    resume: id,
    sessionKey: 0,
    runtimeId,
    persistPreview: false,
    waiting: !!starting,
    defaultPermissionMode: settings.agent.permissionDefault === "inherit" ? undefined : settings.agent.permissionDefault,
    defaultOutputStyle: settings.agent.outputStyle,
  })
  const ready = state.connection === "ready"
  const transcriptView = settings.appearance.transcriptView
  const viewSync = useCodingFocusMode(ready && !personalMode, transcriptView === "focus", runtimeId, request)
  const canSend = personalMode || viewSync.canSend
  useThinkingDisplay(ready && !personalMode, transcriptView, runtimeId, request)

  useSyncExternalStore(subscribeSideChats, sideChatsVersion, sideChatsVersion)
  const waitingQuote = sideChatQuote(id)
  // Shown until the conversation brings it back as a message.
  const [firstText, setFirstText] = useState(starting?.text)
  if (starting?.text && starting.text !== firstText) setFirstText(starting.text)
  const [ownQuote, setOwnQuote] = useState<{ text: string; key: number }>()

  const rootRef = useRef<HTMLDivElement>(null)
  // Only being opened takes the keyboard; coming back to its tab, or to the app, does not.
  const focused = useRef(0)
  useEffect(() => {
    if (!visible || focused.current === focusKey) return
    focused.current = focusKey
    rootRef.current?.querySelector<HTMLTextAreaElement>(".noa-side-chat-composer textarea")?.focus({ preventScroll: true })
  }, [visible, focusKey])

  const drafts = useRef(new Map<string, unknown>())
  const footerRef = useRef<HTMLDivElement>(null)
  const footerHeight = useElementHeight(footerRef)
  const onSend = useEvent((content: Parameters<typeof sendMessage>[0]) =>
    canSend ? sendMessage(content, state.busy && settings.composer.followUpMode === "steer" ? "steer" : undefined) : Promise.resolve(false))
  const onCommand = useEvent((action: string, value?: string, images?: ImageBlock[], draft?: AttachmentDraft) => {
    if (action === "stop") interrupt()
    else if (action === "plan") setPermissionMode("plan")
    else if (action === "reload") reloadCommands()
    else if (action === "btw") return openSideChatWith(host, draft, { text: value, images, fresh: true, focusView: transcriptView === "focus" })
    else if (action === "status" || action === "usage" || action === "context" || action === "stats") {
      const show = (current: typeof state) => {
        const card = commandCardFor(action, current, { title, cwd, sessionId: id })
        if (typeof card === "string") notify(card)
        else addCommandCard(`/${action}`, card)
      }
      if (action === "stats" || state.busy) show(state)
      else afterContextRefresh(show)
    } else notify(`Use /${action} in the main conversation.`)
  })

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={title}
      data-personal-conversation={personalMode || undefined}
      className="flex h-full min-h-0 flex-col font-ui"
      style={{ "--composer-overlay": `${footerHeight}px` } as CSSProperties}
      // Handled here, so Escape stops this side chat and not the main session's turn.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.target instanceof HTMLTextAreaElement || document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return
        event.preventDefault()
        if (state.busy) interrupt()
      }}
    >
      {state.turns.length > 0 ? (
        <MessageList
          turns={state.turns}
          cwd={cwd}
          sessionId={id}
          busy={state.busy}
          activePromptId={state.activePromptId}
          result={state.result}
          readingWidth={settings.appearance.maxWidth}
          tasks={state.tasks}
          onStopTask={stopTask}
          liveDiff={state.liveDiff}
          onQuote={(text) => setOwnQuote({ text, key: Date.now() })}
          onAddToPrompt={onAddToPrompt}
          historyBefore={state.historyBefore}
          historyLoading={state.historyLoading}
          onLoadEarlier={loadEarlier}
          transcriptView={transcriptView}
          personalMode={personalMode}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-related px-6 text-center text-chat-sm text-[var(--text-tertiary)]">
          {firstText && <p className="m-0 max-w-full whitespace-pre-wrap break-words text-[var(--text-secondary)]">{firstText}</p>}
          {starting?.error ? (
            <>
              <p role="alert" className="m-0 max-w-full break-words text-[#C24444]">{starting.error}</p>
              <button type="button" onClick={() => retrySideChat(host, id)} className="noa-press h-6 rounded-md px-2 text-caption text-[var(--accent-color)] hover:bg-[var(--fill-hover)]">Try again</button>
            </>
          ) : starting ? (
            <p role="status" className="m-0 text-caption">{host.sessionId ? "Starting side chat…" : "Starts with this session. Send your first message there."}</p>
          ) : ready && !firstText && <p className="m-0">Ask about the conversation so far, or for a change on the side. Nothing here is added to the main session.</p>}
        </div>
      )}
      <div ref={footerRef} className="noa-conversation-footer">
        <div className="noa-side-chat-composer noa-conversation-column noa-composer-column flex flex-col gap-related" style={{ "--noa-reading-measure": `${settings.appearance.maxWidth}px` } as CSSProperties}>
          {viewSync.failed && <p role="alert" className="m-0 px-2 text-caption text-[var(--text-danger)]">Couldn’t confirm the transcript view with the agent. Reconnect to retry.</p>}
          {(state.permissions.length > 0 || state.elicitations.length > 0) && (
            <div className="flex min-h-0 max-h-[50vh] flex-col gap-related overflow-y-auto p-px">
              {state.permissions.map((permission) => (
                <PermissionCard key={permission.requestId} permission={permission} onAnswer={answerPermission} draft={drafts.current.get(permission.requestId) as never} onDraftChange={(draft) => drafts.current.set(permission.requestId, draft)} />
              ))}
              {state.elicitations.map((elicitation) => (
                <ElicitationCard key={elicitation.requestId} request={elicitation} onAnswer={answerElicitation} draft={drafts.current.get(elicitation.requestId) as never} onDraftChange={(draft) => drafts.current.set(elicitation.requestId, draft)} />
              ))}
            </div>
          )}
          {state.queue.length > 0 && (
            <QueuedMessages
              messages={state.queue}
              busy={state.busy}
              paused={state.queuePaused}
              editing={false}
              onMove={moveQueued}
              onRemove={removeQueued}
              onEdit={noop}
              onSteer={steerQueued}
              onRetry={(queuedId) => {
                moveQueued(queuedId, 0)
                setQueuePaused(false)
                runQueued()
              }}
              onRun={runQueued}
              onPaused={setQueuePaused}
            />
          )}
          {[error, state.turns.some((turn) => turn.role === "assistant" && turn.error === state.error) ? undefined : state.error].map((text, index) => text && <p key={index} role="alert" className="m-0 break-words px-1 text-caption text-[#C24444]">{text}</p>)}
          {readOnly && <p className="m-0 px-1 text-caption text-[var(--sidebar-text-muted)]">The main session moved into a worktree, so this side chat can’t edit files.</p>}
          {state.notice && <p role="status" className="m-0 px-1 text-caption text-[var(--sidebar-text-muted)]">{state.notice}</p>}
          <Composer
            draftKey={`noa-agent.draft:${cwd}:${id}`}
            effort={state.effort}
            onEffort={setEffort}
            cwd={cwd}
            projects={projects}
            personalMode={personalMode}
            onProject={noop}
            onBranchChange={noop}
            onWorktree={async () => {}}
            newTask={false}
            quote={waitingQuote ?? ownQuote}
            onQuoteConsumed={() => { if (waitingQuote) takeSideChatQuote(id); else setOwnQuote(undefined) }}
            contextUsage={settings.composer.showContextUsage ? state.contextUsage : undefined}
            sendShortcut={settings.composer.sendShortcut}
            followUpMode={settings.composer.followUpMode}
            showFullAccess={settings.composer.showFullAccess}
            systemCaret={settings.composer.systemCaret}
            mascot={settings.composer.mascot}
            connection={state.connection}
            readOnly={!!state.external}
            busy={state.busy}
            models={state.models}
            model={state.model}
            mode={state.permissionMode}
            commands={state.commands}
            terminalCommands={state.terminalCommands}
            onNotice={notify}
            onSend={onSend}
            viewSync={viewSync.failed ? "failed" : viewSync.pending ? "pending" : undefined}
            onCommand={onCommand}
            onInterrupt={interrupt}
            onModel={setModel}
            onMode={setPermissionMode}
          />
        </div>
      </div>
    </div>
  )
}
