/**
 * SDK types, re-exported from:
 * - sdk/coreTypes.ts - Common serializable types (messages, configs)
 * - sdk/runtimeTypes.ts - Non-serializable types (callbacks, interfaces)
 */

import type { z } from 'zod/v4'
import {
  AsyncHookJSONOutputSchema,
  HookInputSchema,
  HookJSONOutputSchema,
  SDKStatusSchema,
  ModelInfoSchema,
  SDKMessageSchema,
  SDKUserMessageSchema,
  SDKUserMessageReplaySchema,
  PermissionUpdateSchema,
  PermissionResultSchema,
  McpServerStatusSchema,
  RewindFilesResultSchema,
  McpServerConfigForProcessTransportSchema,
  SDKPartialAssistantMessageSchema,
} from './sdk/coreSchemas.js'

export type {
  SDKControlRequest,
  SDKControlResponse,
} from './sdk/controlTypes.js'
// Re-export core types (common serializable types)
export * from './sdk/coreTypes.js'
// Re-export runtime types (callbacks, interfaces with methods)
export * from './sdk/runtimeTypes.js'

// Re-export settings types (generated from settings JSON schema)
export type Settings = Record<string, unknown>

// Re-export commonly used types from coreSchemas
export type SDKStatus = z.infer<typeof SDKStatusSchema>
export type ModelInfo = z.infer<typeof ModelInfoSchema>
export type SDKMessage = z.infer<typeof SDKMessageSchema>
export type SDKUserMessage = z.infer<typeof SDKUserMessageSchema>
export type SDKUserMessageReplay = z.infer<typeof SDKUserMessageReplaySchema>
export type HookInput = z.infer<typeof HookInputSchema>
export type HookJSONOutput = z.infer<typeof HookJSONOutputSchema>
export type AsyncHookJSONOutput = z.infer<typeof AsyncHookJSONOutputSchema>
export type SyncHookJSONOutput = Exclude<
  HookJSONOutput,
  AsyncHookJSONOutput
>
export type PermissionUpdate = z.infer<typeof PermissionUpdateSchema>
export type PermissionResult = z.infer<typeof PermissionResultSchema>
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>
export type RewindFilesResult = z.infer<typeof RewindFilesResultSchema>
export type McpServerConfigForProcessTransport = z.infer<
  typeof McpServerConfigForProcessTransportSchema
>
export type SDKPartialAssistantMessage = z.infer<
  typeof SDKPartialAssistantMessageSchema
>
