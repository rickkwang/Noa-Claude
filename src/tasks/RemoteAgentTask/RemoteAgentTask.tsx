/**
 * Remote Agent Task stub.
 * Cloud remote agent tasks are unavailable in Noa.
 */

import { getRemoteSessionUrl } from '../../constants/product.js'
import type { SDKMessage } from '../../entrypoints/agentSdkTypes.js'
import type { SetAppState, Task, TaskStateBase } from '../../Task.js'
import type { BackgroundRemoteSessionPrecondition } from '../../utils/background/remote/remoteSession.js'
import type { TodoList } from '../../utils/todo/types.js'

const REMOTE_TASK_TYPES = [
  'remote-agent',
  'ultraplan',
  'ultrareview',
  'autofix-pr',
  'background-pr',
] as const

export type RemoteTaskType = (typeof REMOTE_TASK_TYPES)[number]

export type AutofixPrRemoteTaskMetadata = {
  owner: string
  repo: string
  prNumber: number
}

export type RemoteTaskMetadata = AutofixPrRemoteTaskMetadata

export type RemoteAgentTaskState = TaskStateBase & {
  type: 'remote_agent'
  remoteTaskType: RemoteTaskType
  remoteTaskMetadata?: RemoteTaskMetadata
  sessionId: string
  command: string
  title: string
  todoList: TodoList
  log: SDKMessage[]
  isLongRunning?: boolean
  pollStartedAt: number
  isRemoteReview?: boolean
  reviewProgress?: {
    stage?: 'finding' | 'verifying' | 'synthesizing'
    bugsFound: number
    bugsVerified: number
    bugsRefuted: number
  }
  isUltraplan?: boolean
  ultraplanPhase?: 'needs_input' | 'plan_ready'
}

export type RemoteAgentPreconditionResult =
  | { eligible: true }
  | { eligible: false; errors: BackgroundRemoteSessionPrecondition[] }

export async function checkRemoteAgentEligibility(
  _options?: { skipBundle?: boolean },
): Promise<RemoteAgentPreconditionResult> {
  return {
    eligible: false,
    errors: [
      {
        type: 'unsupported',
        message: 'Cloud remote agent sessions are not available in Noa.',
      },
    ],
  }
}

export function formatPreconditionError(
  errors: BackgroundRemoteSessionPrecondition[],
): string {
  return (
    errors[0]?.message ?? 'Cloud remote agent sessions are not available in Noa.'
  )
}

export function getRemoteTaskSessionUrl(sessionId: string): string {
  return getRemoteSessionUrl(sessionId)
}

export function registerRemoteAgentTask(
  _options: Record<string, unknown>,
): { taskId: string; cleanup: () => void } {
  throw new Error('Cloud remote agent sessions are not available in Noa.')
}

export async function restoreRemoteAgentTasks(
  _options?: Record<string, unknown>,
): Promise<void> {}

export const RemoteAgentTask: Task = {
  name: 'RemoteAgentTask',
  type: 'remote_agent',
  async kill(_taskId: string, _setAppState: SetAppState): Promise<void> {},
}
