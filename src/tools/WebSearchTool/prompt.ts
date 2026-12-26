// @ts-nocheck
import { isPersonalSession } from '../../bootstrap/state.js'
import { getLocalMonthYear } from 'src/constants/common.js'
import { shouldUseCompactSystemPrompt } from '../../constants/systemPromptCompact.js'

export const WEB_SEARCH_TOOL_NAME = 'WebSearch'

// anthropicSearch: false when searches go to a configured search API, OpenAI
// or Gemini, where Anthropic's "US-only" limit doesn't apply.
export function getWebSearchPrompt(
  model?: string,
  anthropicSearch = true,
): string {
  const currentMonthYear = getLocalMonthYear()
  if (shouldUseCompactSystemPrompt(model)) {
    const citationLine = isPersonalSession()
      ? '- Keep links minimal in chat: include only the 1–3 most relevant markdown links inline or at the end unless the user asks for full sources.'
      : '- After answering from results, end with a "Sources:" list of the URLs you used as markdown links.'
    // Ported from upstream's lean variant, which assumes Anthropic's
    // server-side search (`web_search_20250305`). The
    // "US-only" limit applies only when that same backend serves the request,
    // hence anthropicSearch. The mandatory "Sources:" list is stricter than
    // our verbose text, which no lean model ever sees.
    return `Search the web. Returns result blocks with titles and URLs.${anthropicSearch ? ' US-only.' : ''}

- The current month is ${currentMonthYear} — use this when searching for recent information.
- \`allowed_domains\` / \`blocked_domains\` filter results.
- \`recency\` (\`day\`/\`week\`/\`month\`) and \`topic\` (\`news\`/\`general\`) scope time-sensitive or news searches; omit exact calendar dates from \`query\` when \`recency\` is set.
${citationLine}`
  }
  const citationGuidance = isPersonalSession()
    ? `Citation guidance:
  - Keep links minimal in chat: share only the 1–3 markdown hyperlinks that matter most (inline or at the end) instead of dumping a long Sources list, unless the user asks for full sources`
    : `Citation guidance:
  - When web results materially support your answer, cite the relevant URLs as markdown hyperlinks
  - Include a "Sources:" section when links help the user verify the answer or continue the task
  - If the answer is short and naturally includes inline links, a separate Sources section is optional
  - Example format:

    [Your answer here]

    Sources:
    - [Source Title 1](https://example.com/1)
    - [Source Title 2](https://example.com/2)`

  return `
- Allows Claude to search the web and use the results to inform responses
- Provides up-to-date information for current events and recent data
- Returns search result information formatted as search result blocks, including links as markdown hyperlinks
- Use this tool for accessing information beyond Claude's knowledge cutoff
- Searches are performed automatically within a single API call

${citationGuidance}

Usage notes:
  - Domain filtering is supported to include or block specific websites
  - Pass \`recency\` (\`day\`, \`week\`, or \`month\`) and \`topic: "news"\` for breaking news, daily digests, or recent developments, and avoid putting an exact calendar date in \`query\` when \`recency\` is set so past-24h results are not filtered out

Query guidance:
  - The current month is ${currentMonthYear}. Use current-date terms when the user is asking about recent information, current events, release status, or other time-sensitive topics
  - Do not force the current year into evergreen documentation or stable reference searches when it would reduce result quality
  - Example: for "latest React docs", using the current year may help; for a stable API or RFC lookup, it may be unnecessary
`
}
