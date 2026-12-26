import type { z } from 'zod/v4'
import {
  StdoutMessageSchema,
  StdinMessageSchema,
  SDKControlRequestSchema,
  SDKControlResponseSchema,
  SDKControlInitializeRequestSchema,
  SDKControlInitializeResponseSchema,
  SDKControlMcpSetServersResponseSchema,
  SDKControlReloadPluginsResponseSchema,
} from './controlSchemas.js'
import {
  SDKPartialAssistantMessageSchema,
} from './coreSchemas.js'
export { SDKPartialAssistantMessageSchema } from './coreSchemas.js'

export type StdoutMessage = z.infer<typeof StdoutMessageSchema>
export type StdinMessage = z.infer<typeof StdinMessageSchema>
export type SDKControlRequest = z.infer<typeof SDKControlRequestSchema>
export type SDKControlResponse = z.infer<typeof SDKControlResponseSchema>
export type SDKControlInitializeRequest = z.infer<typeof SDKControlInitializeRequestSchema>
export type SDKControlInitializeResponse = z.infer<typeof SDKControlInitializeResponseSchema>
export type SDKControlMcpSetServersResponse = z.infer<typeof SDKControlMcpSetServersResponseSchema>
export type SDKControlReloadPluginsResponse = z.infer<typeof SDKControlReloadPluginsResponseSchema>
export type SDKPartialAssistantMessage = z.infer<
  typeof SDKPartialAssistantMessageSchema
>
