export async function checkIsGitClean(): Promise<boolean> {
  return true
}

export function checkNeedsClaudeAiLogin(): boolean {
  return false
}

export async function checkGithubAppInstalled(
  _owner: string,
  _repo: string,
): Promise<boolean> {
  return false
}
