export type BackgroundRemoteSessionPrecondition = {
  type: string
  message?: string
}

export async function checkBackgroundRemoteSessionEligibility(
  _options?: Record<string, unknown>,
): Promise<BackgroundRemoteSessionPrecondition[]> {
  return [
    {
      type: 'unsupported',
      message: 'Cloud remote agent sessions are not available in Noa.',
    },
  ]
}
