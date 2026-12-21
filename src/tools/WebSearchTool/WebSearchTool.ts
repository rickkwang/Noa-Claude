// @ts-nocheck
import type {
  BetaContentBlock,
  BetaWebSearchTool20250305,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import {
  modelRejectsForcedToolChoice,
  vertexModelSupportsWebSearch,
} from 'src/utils/betas.js'
import {
  getAPIProvider,
  isDirectFirstParty,
} from 'src/utils/model/providers.js'
import type { PermissionResult } from 'src/utils/permissions/PermissionResult.js'
import { z } from 'zod/v4'
import { queryModelWithStreaming } from '../../services/api/claude.js'
import { isGeminiOpenAIBaseUrl } from '../../services/api/client.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { AbortError } from '../../utils/errors.js'
import { logError } from '../../utils/log.js'
import { createUserMessage } from '../../utils/messages.js'
import { getMainLoopModel } from '../../utils/model/model.js'
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { modelThinkingCannotBeDisabled } from '../../utils/thinking.js'
import {
  getMaxWebSearchesPerSession,
  getWebSearchCalls,
  incrementWebSearchCalls,
} from '../../utils/task/sessionBudget.js'
import {
  buildSearchScopeHint,
  filterHitsByDomain,
  getConfiguredSearchBackend,
  searchWithBackend,
  searchWithGemini,
  normalizeSearchDomain,
} from './backends.js'
import { getWebSearchPrompt, WEB_SEARCH_TOOL_NAME } from './prompt.js'
import {
  getToolUseSummary,
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
} from './UI.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(2).describe('The search query to use'),
    allowed_domains: z
      .array(z.string())
      .optional()
      .describe('Only include search results from these domains'),
    blocked_domains: z
      .array(z.string())
      .optional()
      .describe('Never include search results from these domains'),
    recency: z
      .enum(['day', 'week', 'month'])
      .optional()
      .describe('Restrict results to a recent time window (day, week, or month)'),
    topic: z
      .enum(['general', 'news'])
      .optional()
      .describe('Use "news" for current events and news coverage, or "general" for standard web search'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

type Input = z.infer<InputSchema>

const searchResultSchema = lazySchema(() => {
  const searchHitSchema = z.object({
    title: z.string().describe('The title of the search result'),
    url: z.string().describe('The URL of the search result'),
    snippet: z
      .string()
      .optional()
      .describe('Text excerpt, from search APIs that return one'),
  })

  return z.object({
    tool_use_id: z.string().describe('ID of the tool use'),
    content: z.array(searchHitSchema).describe('Array of search hits'),
  })
})

export type SearchResult = z.infer<ReturnType<typeof searchResultSchema>>

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().describe('The search query that was executed'),
    results: z
      .array(z.union([searchResultSchema(), z.string()]))
      .describe('Search results and/or text commentary from the model'),
    durationSeconds: z
      .number()
      .describe('Time taken to complete the search operation'),
    searchCount: z
      .number()
      .optional()
      .describe('Searches run, when it differs from the result blocks'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

// Re-export WebSearchProgress from centralized types to break import cycles
export type { WebSearchProgress } from '../../types/tools.js'

import type { WebSearchProgress } from '../../types/tools.js'

function makeToolSchema(input: Input): BetaWebSearchTool20250305 {
  return {
    // Not `web_search_20260209`: its dynamic filtering runs through code
    // execution, which this one-tool request does not grant, so the search
    // model answers "no code-execution calls left" without searching.
    type: 'web_search_20250305',
    name: 'web_search',
    allowed_domains: input.allowed_domains,
    blocked_domains: input.blocked_domains,
    max_uses: 8, // Hardcoded to 8 searches maximum
  }
}

function isChatGPTResponsesRoute(): boolean {
  return (
    getAPIProvider() === 'openaiCompatible' &&
    process.env.NOA_CLAUDE_OPENAI_AUTH === 'chatgpt'
  )
}

function isGeminiRoute(): boolean {
  return (
    getAPIProvider() === 'openaiCompatible' &&
    process.env.NOA_CLAUDE_OPENAI_AUTH !== 'chatgpt' &&
    isGeminiOpenAIBaseUrl(process.env.OPENAI_BASE_URL ?? '')
  )
}

function makeOutputFromSearchResponse(
  result: BetaContentBlock[],
  query: string,
  durationSeconds: number,
): Output {
  // The result is a sequence of these blocks:
  // - text to start -- always?
  // [
  //    - server_tool_use
  //    - web_search_tool_result
  //    - text and citation blocks intermingled
  //  ]+  (this block repeated for each search)

  const results: (SearchResult | string)[] = []
  let textAcc = ''
  let inText = true

  for (const block of result) {
    if (block.type === 'server_tool_use') {
      if (inText) {
        inText = false
        if (textAcc.trim().length > 0) {
          results.push(textAcc.trim())
        }
        textAcc = ''
      }
      continue
    }

    if (block.type === 'web_search_tool_result') {
      // Handle error case - content is a WebSearchToolResultError
      if (!Array.isArray(block.content)) {
        const errorMessage = `Web search error: ${block.content.error_code}`
        logError(new Error(errorMessage))
        results.push(errorMessage)
        continue
      }
      // Success case - add results to our collection
      const hits = block.content.map(r => ({ title: r.title, url: r.url }))
      results.push({
        tool_use_id: block.tool_use_id,
        content: hits,
      })
    }

    if (block.type === 'text') {
      if (inText) {
        textAcc += block.text
      } else {
        inText = true
        textAcc = block.text
      }
    }
  }

  if (textAcc.length) {
    results.push(textAcc.trim())
  }

  return {
    query,
    results,
    durationSeconds,
  }
}

function isSearchAvailable(): boolean {
  const provider = getAPIProvider()

  // A search API the user configured serves every provider.
  if (getConfiguredSearchBackend()) {
    return true
  }

  // Enable for direct firstParty only. A custom ANTHROPIC_BASE_URL also reports
  // firstParty, but Anthropic-compatible 3P endpoints may not support the
  // server-side web_search tool.
  if (isDirectFirstParty()) {
    return true
  }

  // Enable for Vertex AI with supported models (Claude 4.0+). Bedrock does
  // not serve the server-side web search tool at all.
  if (provider === 'vertex') {
    return vertexModelSupportsWebSearch(getMainLoopModel())
  }

  // Foundry only ships models that already support Web Search
  if (provider === 'foundry') {
    return true
  }

  // The ChatGPT Responses route has OpenAI's hosted web_search tool, which
  // the shim maps from the Anthropic server tool; Gemini searches through
  // native grounding (see backends.ts).
  return isChatGPTResponsesRoute() || isGeminiRoute()
}

export const WebSearchTool = buildTool({
  name: WEB_SEARCH_TOOL_NAME,
  searchHint: 'search the web for current information',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  async description(input) {
    return `Claude wants to search the web for: ${input.query}`
  },
  userFacingName() {
    return 'Web Search'
  },
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Searching for ${summary}` : 'Searching the web'
  },
  isEnabled() {
    return isSearchAvailable()
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.query
  },
  async checkPermissions(_input): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'WebSearchTool requires permission.',
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: WEB_SEARCH_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt({ model }) {
    return getWebSearchPrompt(
      model,
      isSearchAvailable() &&
        !getConfiguredSearchBackend() &&
        !isChatGPTResponsesRoute() &&
        !isGeminiRoute(),
    )
  },
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  extractSearchText() {
    // renderToolResultMessage shows only "Did N searches in Xs" chrome —
    // the results[] content never appears on screen. Heuristic would index
    // string entries in results[] (phantom match). Nothing to search.
    return ''
  },
  async validateInput(input) {
    // Keep a defensive validation guard for callers that invoke the tool
    // directly or retain a stale tool pool after provider settings change.
    if (!isSearchAvailable()) {
      return {
        result: false,
        message:
          'Web search is not available with this provider. Tell the user they can enable it by setting NOA_CLAUDE_WEB_SEARCH_BACKEND to `searxng` (with NOA_CLAUDE_WEB_SEARCH_URL), `brave` or `tavily` (with NOA_CLAUDE_WEB_SEARCH_API_KEY); searches then go to that service. Do not call WebSearch again unless the user configures it.',
        errorCode: 3,
      }
    }
    const { query, allowed_domains, blocked_domains } = input
    if (!query.length) {
      return {
        result: false,
        message: 'Error: Missing query',
        errorCode: 1,
      }
    }
    if (allowed_domains?.length && blocked_domains?.length) {
      return {
        result: false,
        message:
          'Error: Cannot specify both allowed_domains and blocked_domains in the same request',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async call(rawInput, context, _canUseTool, _parentMessage, onProgress) {
    const input = {
      ...rawInput,
      ...(rawInput.allowed_domains && { allowed_domains: rawInput.allowed_domains.map(normalizeSearchDomain).filter(Boolean) }),
      ...(rawInput.blocked_domains && { blocked_domains: rawInput.blocked_domains.map(normalizeSearchDomain).filter(Boolean) }),
    }
    const startTime = performance.now()
    const { query } = input

    // Session-wide WebSearch cap: soft-fail with a message
    // to the model instead of throwing, so a runaway search loop winds down
    // gracefully with the information it already has.
    const maxSearches = getMaxWebSearchesPerSession()
    const searchesSoFar = getWebSearchCalls()
    if (searchesSoFar >= maxSearches) {
      return {
        data: {
          query,
          results: [
            `Web search was not performed: this session has used its web search budget (${searchesSoFar} of ${maxSearches} WebSearch calls). Continue with the information already gathered instead of issuing more searches; do not work around the limit by querying search engines with curl or wget from the shell, by querying them in a browser or through a computer-use tool, or by searching or fetching through a third-party reader, proxy or archive service. If more searches are genuinely needed, ask the user to raise NOA_CLAUDE_MAX_WEB_SEARCHES_PER_SESSION.`,
          ],
          durationSeconds: 0,
        },
      }
    }
    incrementWebSearchCalls()

    const backend = getConfiguredSearchBackend()
    if (backend || isGeminiRoute()) {
      const signal = context.abortController.signal
      const results: Output['results'] = []
      if (backend) {
        const hits = await searchWithBackend(backend, input, signal)
        results.push({ tool_use_id: 'search-1', content: hits })
      } else {
        const { text, hits } = await searchWithGemini(
          input,
          context.options.mainLoopModel,
          signal,
        )
        if (text.trim()) results.push(text.trim())
        results.push({ tool_use_id: 'search-1', content: hits })
      }
      onProgress?.({
        toolUseID: 'search-1',
        data: {
          type: 'search_results_received',
          resultCount: (results.at(-1) as SearchResult).content.length,
          query,
        },
      })
      return {
        data: {
          query,
          results,
          durationSeconds: (performance.now() - startTime) / 1000,
        },
      }
    }

    // OpenAI's hosted web_search takes no blocked list, and the ChatGPT route
    // is not known to accept its allowed-domain filter, so both lists travel
    // as instructions and the returned links are filtered here.
    const chatgpt = isChatGPTResponsesRoute()
    const domainHint = !chatgpt
      ? ''
      : input.allowed_domains?.length
        ? `\nOnly use sources from: ${input.allowed_domains.join(', ')}`
        : input.blocked_domains?.length
          ? `\nDo not use sources from: ${input.blocked_domains.join(', ')}`
          : ''
    const scopeHint = buildSearchScopeHint(input)
    const userMessage = createUserMessage({
      content:
        'Perform a web search for the query: ' + query + domainHint + scopeHint,
    })
    const searchModel = context.options.mainLoopModel
    const toolSchema = makeToolSchema(input)

    const appState = context.getAppState()
    const queryStream = queryModelWithStreaming({
      messages: [userMessage],
      systemPrompt: asSystemPrompt([
        'You run a web search for another Claude model, which is waiting on the result and can search again. Search once, then reply with a brief summary of the results.',
      ]),
      thinkingConfig: { type: 'disabled' as const },
      tools: [],
      signal: context.abortController.signal,
      options: {
        getToolPermissionContext: async () => appState.toolPermissionContext,
        model: searchModel,
        // Forced tool_choice is a 400 on models that reject it outright and on
        // models whose thinking stays on despite `disabled` above (the API
        // refuses forced tool use with thinking). On ChatGPT the search is a
        // hosted tool, not a function that tool_choice can name. Dropping to
        // `auto` is safe: the search tool is the only one in the schema.
        toolChoice:
          chatgpt ||
          modelRejectsForcedToolChoice(searchModel) ||
          modelThinkingCannotBeDisabled(searchModel)
            ? undefined
            : { type: 'tool', name: 'web_search' },
        isNonInteractiveSession: context.options.isNonInteractiveSession,
        hasAppendSystemPrompt: !!context.options.appendSystemPrompt,
        extraToolSchemas: [toolSchema],
        querySource: 'web_search_tool',
        enablePromptCaching: false,
        agents: context.options.agentDefinitions.activeAgents,
        mcpTools: [],
        agentId: context.agentId,
        effortValue: appState.effortValue,
      },
    })

    const allContentBlocks: BetaContentBlock[] = []
    let currentToolUseId = null
    let currentToolUseJson = ''
    let progressCounter = 0
    const toolUseQueries = new Map() // Map of tool_use_id to query

    let apiError: string | null = null
    for await (const event of queryStream) {
      if (event.type === 'assistant') {
        if (event.isApiErrorMessage) {
          apiError = event.message.content
            .map(b => (b.type === 'text' ? b.text : ''))
            .join('')
          continue
        }
        allContentBlocks.push(...event.message.content)
        continue
      }

      // Track tool use ID when server_tool_use starts
      if (
        event.type === 'stream_event' &&
        event.event?.type === 'content_block_start'
      ) {
        const contentBlock = event.event.content_block
        if (contentBlock && contentBlock.type === 'server_tool_use') {
          currentToolUseId = contentBlock.id
          currentToolUseJson = ''
          // Note: The ServerToolUseBlock doesn't contain input.query
          // The actual query comes through input_json_delta events
          continue
        }
      }

      // Accumulate JSON for current tool use
      if (
        currentToolUseId &&
        event.type === 'stream_event' &&
        event.event?.type === 'content_block_delta'
      ) {
        const delta = event.event.delta
        if (delta?.type === 'input_json_delta' && delta.partial_json) {
          currentToolUseJson += delta.partial_json

          // Try to extract query from partial JSON for progress updates
          try {
            // Look for a complete query field
            const queryMatch = currentToolUseJson.match(
              /"query"\s*:\s*"((?:[^"\\]|\\.)*)"/,
            )
            if (queryMatch && queryMatch[1]) {
              // The regex properly handles escaped characters
              const query = jsonParse('"' + queryMatch[1] + '"')

              if (
                !toolUseQueries.has(currentToolUseId) ||
                toolUseQueries.get(currentToolUseId) !== query
              ) {
                toolUseQueries.set(currentToolUseId, query)
                progressCounter++
                if (onProgress) {
                  onProgress({
                    toolUseID: `search-progress-${progressCounter}`,
                    data: {
                      type: 'query_update',
                      query,
                    },
                  })
                }
              }
            }
          } catch {
            // Ignore parsing errors for partial JSON
          }
        }
      }

      // Yield progress when search results come in
      if (
        event.type === 'stream_event' &&
        event.event?.type === 'content_block_start'
      ) {
        const contentBlock = event.event.content_block
        if (contentBlock && contentBlock.type === 'web_search_tool_result') {
          // Get the actual query that was used for this search
          const toolUseId = contentBlock.tool_use_id
          const actualQuery = toolUseQueries.get(toolUseId) || query
          const content = contentBlock.content

          progressCounter++
          if (onProgress) {
            onProgress({
              toolUseID: toolUseId || `search-progress-${progressCounter}`,
              data: {
                type: 'search_results_received',
                resultCount: Array.isArray(content) ? content.length : 0,
                query: actualQuery,
              },
            })
          }
        }
      }
    }

    // Process the final result
    const endTime = performance.now()
    const durationSeconds = (endTime - startTime) / 1000

    const data = makeOutputFromSearchResponse(
      allContentBlocks,
      query,
      durationSeconds,
    )
    if (
      context.abortController.signal.aborted &&
      data.results.every(r => typeof r === 'string' || r.content.length === 0)
    ) {
      throw new AbortError()
    }
    if (apiError !== null && data.results.length === 0) {
      throw new Error(apiError)
    }
    if (chatgpt) {
      // OpenAI cites sources per answer, not per search, so every citation
      // lands in one result block however many searches ran.
      data.searchCount = allContentBlocks.filter(
        b => b.type === 'server_tool_use',
      ).length
      data.results = data.results.map(result =>
        typeof result === 'string'
          ? result
          : {
              ...result,
              content: filterHitsByDomain(
                result.content,
                input.allowed_domains,
                input.blocked_domains,
              ),
            },
      )
    }
    return { data }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const { query, results } = output

    let formattedOutput = `Web search results for query: "${query}"\n\n`

    // Process the results array - it can contain both string summaries and search result objects.
    // Guard against null/undefined entries that can appear after JSON round-tripping
    // (e.g., from compaction or transcript deserialization).
    ;(results ?? []).forEach(result => {
      if (result == null) {
        return
      }
      if (typeof result === 'string') {
        // Text summary
        formattedOutput += result + '\n\n'
      } else {
        // Search result with links
        if (result.content?.length > 0) {
          formattedOutput += `Links: ${jsonStringify(result.content)}\n\n`
        } else {
          formattedOutput += 'No links found.\n\n'
        }
      }
    })

    formattedOutput +=
      '\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.'

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: formattedOutput.trim(),
    }
  },
} satisfies ToolDef<InputSchema, Output, WebSearchProgress>)
