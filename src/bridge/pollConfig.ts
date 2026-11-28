export type PollIntervalConfig = {
  session_keepalive_interval_v2_ms: number
}

export function getPollIntervalConfig(): PollIntervalConfig {
  return {
    session_keepalive_interval_v2_ms: 0,
  }
}
