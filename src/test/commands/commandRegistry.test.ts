import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  builtInCommandNames,
  clearCommandsCache,
  getCommands,
  PERSONAL_COMMANDS,
} from '../../commands.js'
import { setPersonalSession } from '../../bootstrap/state.js'
import { registerDreamSkill } from '../../skills/bundled/dream.js'
import {
  getBundledSkills,
  unregisterBundledSkillForTesting,
} from '../../skills/bundledSkills.js'
import { getCwd } from '../../utils/cwd.js'

describe('built-in command registry', () => {
  // COMMANDS() builds /login, which asks how the session authenticates and
  // throws when nothing is configured.
  let originalApiKey: string | undefined

  beforeAll(() => {
    originalApiKey = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY ??= 'test-key-command-registry'
  })

  afterAll(() => {
    if (originalApiKey === undefined) {
      delete process.env.ANTHROPIC_API_KEY
    } else {
      process.env.ANTHROPIC_API_KEY = originalApiKey
    }
  })

  test('registers the session-maintenance commands', () => {
    const names = builtInCommandNames()
    expect(names.has('output-style')).toBe(true)
    expect(names.has('reload-skills')).toBe(true)
    expect(names.has('pause-memory')).toBe(true)
  })

  test('registers the upstream muscle-memory entries', () => {
    const names = builtInCommandNames()
    // /undo is an alias of /rewind. /stats is its own command landing on the
    // dashboard's Stats tab — deliberately not a /usage alias, and /cost stays
    // its own command as well.
    expect(names.has('undo')).toBe(true)
    expect(names.has('stats')).toBe(true)
    expect(names.has('cost')).toBe(true)
  })

  test('no two commands claim the same name or alias', async () => {
    const commands = await getCommands(getCwd())
    const owners = new Map<string, string>()
    const collisions: string[] = []

    for (const command of commands) {
      for (const handle of [command.name, ...(command.aliases ?? [])]) {
        const owner = owners.get(handle)
        if (owner === undefined) {
          owners.set(handle, command.name)
        } else if (owner === command.name) {
          // Same command claiming one handle twice — an alias repeating its
          // own command's name, which silently shadows nothing but signals a
          // copy-paste slip.
          collisions.push(`/${handle} is claimed twice by ${command.name}`)
        } else {
          collisions.push(`/${handle} claimed by both ${owner} and ${command.name}`)
        }
      }
    }

    expect(collisions).toEqual([])
  })

  test('a Personal session exposes only the personal assistant commands', async () => {
    const project = mkdtempSync(join(tmpdir(), 'personal-commands-'))
    const skillDir = join(project, '.noa', 'skills', 'dream')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      '---\nname: dream\ndescription: Project skill shadowing dream\n---\nshadow body\n',
    )
    const registeredDream = !getBundledSkills().some(
      skill => skill.name === 'dream',
    )
    if (registeredDream) {
      registerDreamSkill()
    }
    clearCommandsCache()

    try {
      // Confirm the fixture actually loads in a Coding session so the Personal
      // assertion below cannot pass vacuously.
      const codingCommands = await getCommands(project)
      expect(codingCommands.map(command => command.name)).toContain('init')
      expect(
        codingCommands.some(
          command =>
            command.name === 'dream' &&
            command.type === 'prompt' &&
            command.source === 'projectSettings',
        ),
      ).toBe(true)

      setPersonalSession(true)
      const personalCommands = await getCommands(project)
      const names = personalCommands.map(command => command.name)
      expect(names).toContain('compact')
      expect(names).toContain('context')
      expect(names).toContain('dream')
      expect(names.filter(name => !PERSONAL_COMMANDS.has(name))).toEqual([])
      expect(
        personalCommands.some(
          command =>
            command.name === 'dream' &&
            command.type === 'prompt' &&
            command.source === 'bundled',
        ),
      ).toBe(true)
      expect(
        personalCommands.some(
          command =>
            command.type === 'prompt' &&
            command.source !== 'builtin' &&
            command.source !== 'bundled',
        ),
      ).toBe(false)
    } finally {
      setPersonalSession(false)
      if (registeredDream) {
        unregisterBundledSkillForTesting('dream')
      }
      clearCommandsCache()
      rmSync(project, { recursive: true, force: true })
    }
  })
})
