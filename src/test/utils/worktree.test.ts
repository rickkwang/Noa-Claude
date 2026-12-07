import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import { getCwdState, setCwdState } from '../../bootstrap/state.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import {
  cleanupStaleAgentWorktrees,
  createAgentWorktree,
  getOrCreateWorktree,
  removeAgentWorktree,
} from '../../utils/worktree.js'
import {
  resetSettingsCache,
  setSessionSettingsCache,
} from '../../utils/settings/settingsCache.js'

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${result.stderr.toString()}`,
    )
  }
  return result.stdout.toString().trim()
}

function setTestSettings(settings: Record<string, unknown>): void {
  setSessionSettingsCache({ settings, errors: [] })
}

async function createRepoWithRemote(): Promise<{
  root: string
  repo: string
  remote: string
}> {
  return createRepoWithRemoteBranch('main')
}

async function createRepoWithRemoteBranch(defaultBranch: string): Promise<{
  root: string
  repo: string
  remote: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'noa-worktree-'))
  const repo = join(root, 'repo')
  const remote = join(root, 'remote.git')

  git(root, ['init', '--bare', remote])
  git(root, ['init', '-b', defaultBranch, repo])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'Test User'])
  await writeFile(join(repo, 'file.txt'), 'first\n')
  git(repo, ['add', 'file.txt'])
  git(repo, ['commit', '-m', 'first'])
  git(repo, ['remote', 'add', 'origin', remote])
  git(repo, ['push', '-u', 'origin', defaultBranch])
  git(remote, ['symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`])

  return { root, repo, remote }
}

afterEach(() => {
  resetSettingsCache()
})

describe('worktree creation', () => {
  test('default worktrees are based on the remote default branch', async () => {
    const { root, repo } = await createRepoWithRemote()

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['commit', '-am', 'second'])
      const localHead = git(repo, ['rev-parse', 'HEAD'])
      const remoteHead = git(repo, ['rev-parse', 'origin/main'])

      const created = await getOrCreateWorktree(repo, 'fresh-default-test')
      const worktreeHead = git(created.worktreePath, ['rev-parse', 'HEAD'])

      expect(created.existed).toBe(false)
      expect(created.headCommit).toBe(remoteHead)
      expect(worktreeHead).toBe(remoteHead)
      expect(worktreeHead).not.toBe(localHead)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('ignores replace refs when creating a worktree', async () => {
    const { root, repo } = await createRepoWithRemote()

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['commit', '-am', 'second'])
      const localHead = git(repo, ['rev-parse', 'HEAD'])
      const remoteHead = git(repo, ['rev-parse', 'origin/main'])
      git(repo, ['replace', remoteHead, localHead])

      const created = await getOrCreateWorktree(repo, 'replace-ref-test')

      expect(created.headCommit).toBe(remoteHead)
      expect(await readFile(join(created.worktreePath, 'file.txt'), 'utf8')).toBe(
        'first\n',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('head mode preserves the current local HEAD behavior', async () => {
    const { root, repo } = await createRepoWithRemote()
    setTestSettings({ worktree: { baseRef: 'head' } })

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['commit', '-am', 'second'])
      const localHead = git(repo, ['rev-parse', 'HEAD'])

      const created = await getOrCreateWorktree(repo, 'head-base-test')
      const worktreeHead = git(created.worktreePath, ['rev-parse', 'HEAD'])

      expect(created.existed).toBe(false)
      expect(created.headCommit).toBe(localHead)
      expect(worktreeHead).toBe(localHead)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('fresh mode resolves non-main remote default branches without origin/HEAD', async () => {
    const { root, repo } = await createRepoWithRemoteBranch('trunk')

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['commit', '-am', 'second'])
      const localHead = git(repo, ['rev-parse', 'HEAD'])
      const remoteHead = git(repo, ['rev-parse', 'origin/trunk'])
      git(repo, ['update-ref', '-d', 'refs/remotes/origin/HEAD'])

      const created = await getOrCreateWorktree(repo, 'trunk-default-test')
      const worktreeHead = git(created.worktreePath, ['rev-parse', 'HEAD'])

      expect(created.existed).toBe(false)
      expect(created.headCommit).toBe(remoteHead)
      expect(worktreeHead).toBe(remoteHead)
      expect(worktreeHead).not.toBe(localHead)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('PR worktrees still use FETCH_HEAD regardless of baseRef', async () => {
    const { root, repo, remote } = await createRepoWithRemote()
    setTestSettings({ worktree: { baseRef: 'head' } })

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['checkout', '-b', 'pr-source'])
      git(repo, ['commit', '-am', 'second'])
      const prHead = git(repo, ['rev-parse', 'HEAD'])
      const defaultHead = git(repo, ['rev-parse', 'origin/main'])
      git(repo, ['push', 'origin', 'pr-source'])
      git(remote, ['update-ref', 'refs/pull/123/head', prHead])

      git(repo, ['checkout', 'main'])

      const created = await getOrCreateWorktree(repo, 'pr-base-test', {
        prNumber: 123,
      })
      const worktreeHead = git(created.worktreePath, ['rev-parse', 'HEAD'])

      expect(created.existed).toBe(false)
      expect(created.headCommit).toBe(prHead)
      expect(worktreeHead).toBe(prHead)
      expect(worktreeHead).not.toBe(defaultHead)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('agent worktrees follow the same baseRef policy', async () => {
    const { root, repo } = await createRepoWithRemote()
    // root is deleted below; don't leave the process-wide cwd pointing into it.
    const savedCwd = getCwdState()

    try {
      await writeFile(join(repo, 'file.txt'), 'second\n')
      git(repo, ['commit', '-am', 'second'])
      const localHead = git(repo, ['rev-parse', 'HEAD'])
      const remoteHead = git(repo, ['rev-parse', 'origin/main'])
      setCwdState(repo)

      const created = await runWithCwdOverride(repo, () =>
        createAgentWorktree('agent-fresh-test'),
      )
      const worktreeHead = git(created.worktreePath, ['rev-parse', 'HEAD'])

      expect(created.headCommit).toBe(remoteHead)
      expect(worktreeHead).toBe(remoteHead)
      expect(worktreeHead).not.toBe(localHead)

      await removeAgentWorktree(
        created.worktreePath,
        created.worktreeBranch,
        created.gitRoot,
      )
    } finally {
      setCwdState(savedCwd)
      await rm(root, { recursive: true, force: true })
    }
  })

  test('fresh mode fails clearly when no origin remote exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'noa-worktree-'))
    const repo = join(root, 'repo')

    try {
      git(root, ['init', '-b', 'main', repo])
      git(repo, ['config', 'user.email', 'test@example.com'])
      git(repo, ['config', 'user.name', 'Test User'])
      await writeFile(join(repo, 'file.txt'), 'first\n')
      git(repo, ['add', 'file.txt'])
      git(repo, ['commit', '-m', 'first'])

      await expect(getOrCreateWorktree(repo, 'no-origin-test')).rejects.toThrow(
        'Cannot create a fresh worktree: repository has no remote named "origin".',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('stale agent worktree cleanup', () => {
  async function age(path: string, when: Date): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) await age(join(path, entry.name), when)
      else await utimes(join(path, entry.name), when, when)
    }
    await utimes(path, when, when)
  }

  test('keeps a worktree with recent work or the session inside it', async () => {
    const { root, repo } = await createRepoWithRemote()
    const savedCwd = getCwdState()
    const old = new Date('2020-01-01')
    const cutoff = new Date(Date.now() - 86_400_000)

    try {
      setCwdState(repo)
      const { worktreePath } = await runWithCwdOverride(repo, () =>
        createAgentWorktree('agent-a1234567'),
      )
      await mkdir(join(worktreePath, 'sub'))
      await age(worktreePath, old)

      // A file just saved in a subfolder leaves the root's mtime untouched.
      await writeFile(join(worktreePath, 'sub', 'new.txt'), 'work\n')
      await utimes(join(worktreePath, 'sub'), old, old)
      expect(
        await runWithCwdOverride(repo, () => cleanupStaleAgentWorktrees(cutoff)),
      ).toBe(0)

      await age(worktreePath, old)
      expect(
        await runWithCwdOverride(join(worktreePath, 'sub'), () =>
          cleanupStaleAgentWorktrees(cutoff),
        ),
      ).toBe(0)

      expect(
        await runWithCwdOverride(repo, () => cleanupStaleAgentWorktrees(cutoff)),
      ).toBe(1)
    } finally {
      setCwdState(savedCwd)
      await rm(root, { recursive: true, force: true })
    }
  })
})
