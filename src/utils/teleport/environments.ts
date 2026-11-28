export type EnvironmentKind = 'anthropic_cloud' | 'bridge' | 'local'

export type EnvironmentResource = {
  environment_id: string
  name: string
  kind: EnvironmentKind
  state?: string
}

export async function fetchEnvironments(): Promise<EnvironmentResource[]> {
  return []
}
