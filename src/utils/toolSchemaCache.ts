// @ts-nocheck
import type { BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'

// Session-scoped cache of rendered tool schemas. Tool schemas render at server
// position 2 (before system prompt), so any byte-level change busts the entire
// ~11K-token tool block AND everything downstream. MCP reconnects or dynamic
// content in tool.prompt() cause this churn. Memoizing per-session locks the
// schema bytes at first render.
//
// Lives in a leaf module so auth.ts can clear it without importing api.ts
// (which would create a cycle).
type CachedSchema = BetaTool & {
  strict?: boolean
  eager_input_streaming?: boolean
}

const TOOL_SCHEMA_CACHE = new Map<string, CachedSchema>()
let toolSchemaCacheGeneration = 0

export function getToolSchemaCache(): Map<string, CachedSchema> {
  return TOOL_SCHEMA_CACHE
}

export function getToolSchemaCacheGeneration(): number {
  return toolSchemaCacheGeneration
}

export function clearToolSchemaCache(): void {
  TOOL_SCHEMA_CACHE.clear()
  toolSchemaCacheGeneration++
}
