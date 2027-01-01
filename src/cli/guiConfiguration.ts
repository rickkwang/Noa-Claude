import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { getCurrentProjectConfig, getGlobalConfig } from '../utils/config.js'
import { getSettingsFilePathForSource, updateSettingsForSource } from '../utils/settings/settings.js'
import { SettingsSchema, type SettingsJson } from '../utils/settings/types.js'
import { addMcpConfig, removeMcpConfig, getProjectMcpConfigsFromCwd, doesEnterpriseMcpConfigExist } from '../services/mcp/config.js'
import { settingsChangeDetector } from '../utils/settings/changeDetector.js'
import { filterInvalidPermissionRules } from '../utils/settings/validation.js'
import { validatePermissionRule } from '../utils/settings/permissionValidation.js'
import { errorMessage } from '../utils/errors.js'
import { readFileSync } from '../utils/fileRead.js'

type Scope = 'user' | 'project' | 'local'
const sources = { user: 'userSettings', project: 'projectSettings', local: 'localSettings' } as const
const revision = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Convert null markers to undefined so updateSettingsForSource removes cleared keys,
// and compute the candidate object for schema validation before writing.
function applyPatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base }
  for (const [key, val] of Object.entries(patch)) {
    if (val === null || val === undefined) {
      delete next[key]
    } else if (isPlainObject(val) && isPlainObject(next[key])) {
      const merged = applyPatch(next[key] as Record<string, unknown>, val)
      if (Object.keys(merged).length === 0) delete next[key]
      else next[key] = merged
    } else if (isPlainObject(val)) {
      const cleaned = applyPatch({}, val)
      if (Object.keys(cleaned).length === 0) delete next[key]
      else next[key] = cleaned
    } else {
      next[key] = val
    }
  }
  return next
}

// Express a full document replacement as a merge payload with explicit undefined deletions.
function diffForMerge(previous: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(previous)) {
    if (!(key in next)) out[key] = undefined
  }
  for (const [key, val] of Object.entries(next)) {
    if (isPlainObject(val) && isPlainObject(previous[key])) {
      out[key] = diffForMerge(previous[key] as Record<string, unknown>, val)
    } else {
      out[key] = val
    }
  }
  return out
}

const ruleKinds = ['allow', 'ask', 'deny'] as const

/** The rule as it is in `settings`, valid or not: one that was there before must not block another change. */
function hasRule(settings: Record<string, unknown>, kind: (typeof ruleKinds)[number], rule: unknown): boolean {
  const rules = isPlainObject(settings.permissions) ? settings.permissions[kind] : undefined
  return Array.isArray(rules) && rules.some(existing => JSON.stringify(existing) === JSON.stringify(rule))
}

function validateSettingsObject(next: Record<string, unknown>, previous: Record<string, unknown>) {
  const candidate = structuredClone(next)
  if (isPlainObject(candidate.permissions)) {
    for (const kind of ruleKinds) {
      const rules = candidate.permissions[kind]
      if (!Array.isArray(rules)) continue
      candidate.permissions[kind] = rules.filter(rule =>
        (typeof rule === 'string' && validatePermissionRule(rule, kind).valid) || !hasRule(previous, kind, rule))
    }
  }
  const parsed = SettingsSchema().safeParse(candidate)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const at = issue?.path?.length ? `${issue.path.join('.')}: ` : ''
    throw new Error(`Invalid settings: ${at}${issue?.message ?? 'schema validation failed'}`)
  }
}

// Loading settings leaves out invalid entries, or the whole file. The editor needs what the file
// says, which is also what `keepInvalid` merges a change into.
function readSettings(source: (typeof sources)[Scope]): { value: Record<string, unknown>; error?: string; warnings?: string[] } {
  const path = getSettingsFilePathForSource(source)
  if (!path || !existsSync(path)) return { value: {} }
  try {
    const text = readFileSync(path).replace(/^\uFEFF/, '')
    if (!text.trim()) return { value: {} }
    const raw: unknown = JSON.parse(text)
    if (isPlainObject(raw)) {
      const warnings = filterInvalidPermissionRules(structuredClone(raw), path).map(warning => warning.message)
      return { value: raw, ...(warnings.length && { warnings }) }
    }
    return { value: {}, error: `${path} must contain a JSON object.` }
  } catch (error) {
    return { value: {}, error: `Could not read ${path}: ${errorMessage(error)}` }
  }
}

function mcpConfigs(scope: Scope): Record<string, unknown> {
  if (scope === 'user') return getGlobalConfig().mcpServers ?? {}
  if (scope === 'local') return getCurrentProjectConfig().mcpServers ?? {}
  const result = getProjectMcpConfigsFromCwd(false)
  if (result.errors.length) throw new Error(result.errors.map(error => error.message).join('\n'))
  return Object.fromEntries(Object.entries(result.servers).map(([name, { scope: _, sourceDir: _sourceDir, ...config }]) => [name, config]))
}

export async function guiConfiguration(request: {
  kind: 'permissions' | 'mcp' | 'settings'; scope: Scope; action: 'get' | 'save' | 'patch' | 'remove'; revision?: string; name?: string; value?: Record<string, unknown>
}) {
  const { kind, scope, action } = request
  const source = sources[scope]
  const read = (): { value: Record<string, unknown>; error?: string; warnings?: string[] } => {
    if (kind === 'mcp') return { value: mcpConfigs(scope) }
    const settings = readSettings(source)
    return kind === 'permissions' ? { ...settings, value: (settings.value.permissions ?? {}) as Record<string, unknown> } : settings
  }
  const { value: current, error: readError } = read()
  // The settings editor still needs the path of a file it cannot parse, to open it elsewhere.
  if (readError && !(kind === 'settings' && action === 'get')) throw new Error(readError)
  if (action !== 'get') {
    const requireRevision = !(kind === 'settings' && action === 'patch' && !request.revision)
    if (requireRevision && revision(current) !== request.revision) {
      throw new Error('Configuration changed outside this editor. Reload before saving.')
    }
    if (kind === 'permissions') {
      if (action !== 'save' || !request.value) throw new Error('Missing permission rules.')
      const rules: Record<string, string[]> = {}
      for (const key of ruleKinds) {
        const value = request.value[key]
        const isNew = (rule: unknown) => !hasRule({ permissions: current }, key, rule)
        if (!Array.isArray(value) || value.some(rule => isNew(rule) && !(typeof rule === 'string' && rule.trim() && !rule.includes('\n')))) throw new Error(`Invalid ${key} rules.`)
        for (const rule of (value as string[]).filter(isNew)) {
          const check = validatePermissionRule(rule, key)
          if (!check.valid) throw new Error(`Invalid ${key} rule "${rule}": ${check.error}`)
        }
        rules[key] = [...new Set(value as string[])]
      }
      const result = updateSettingsForSource(source, settings => {
        if (revision(settings.permissions ?? {}) !== request.revision) throw new Error('Configuration changed outside this editor. Reload before saving.')
        return { permissions: { ...settings.permissions, ...rules } }
      }, { keepInvalid: true })
      if (result.error) throw result.error
      settingsChangeDetector.notifyChange(source)
    } else if (kind === 'settings') {
      if ((action !== 'save' && action !== 'patch') || !request.value || !isPlainObject(request.value)) {
        throw new Error('Missing settings object.')
      }
      if (action === 'save') {
        validateSettingsObject(request.value, current)
        const nextDoc = request.value
        const result = updateSettingsForSource(source, settings => {
          if (revision(settings ?? {}) !== request.revision) {
            throw new Error('Configuration changed outside this editor. Reload before saving.')
          }
          return diffForMerge((settings ?? {}) as Record<string, unknown>, nextDoc) as SettingsJson
        }, { keepInvalid: true })
        if (result.error) throw result.error
      } else {
        const patch = request.value
        const result = updateSettingsForSource(source, settings => {
          const prev = (settings ?? {}) as Record<string, unknown>
          if (request.revision && revision(prev) !== request.revision) {
            throw new Error('Configuration changed outside this editor. Reload before saving.')
          }
          const nextDoc = applyPatch(prev, patch)
          validateSettingsObject(nextDoc, prev)
          return diffForMerge(prev, nextDoc) as SettingsJson
        }, { keepInvalid: true })
        if (result.error) throw result.error
      }
      settingsChangeDetector.notifyChange(source)
    } else {
      if (doesEnterpriseMcpConfigExist()) throw new Error('MCP servers are managed by your organization.')
      if (!request.name || !/^[A-Za-z0-9_-]+$/.test(request.name)) throw new Error('Use letters, numbers, hyphens or underscores for the server name.')
      const checkRevision = (servers: Record<string, unknown>) => {
        if (revision(servers) !== request.revision) throw new Error('Configuration changed outside this editor. Reload before saving.')
      }
      if (action === 'remove') await removeMcpConfig(request.name, scope, checkRevision)
      else await addMcpConfig(request.name, request.value, scope, true, checkRevision)
    }
  }
  const { value, error, warnings } = read()
  return {
    value,
    ...(error && { error }),
    ...(warnings && { warnings }),
    revision: revision(value),
    path: kind === 'permissions' || kind === 'settings' ? getSettingsFilePathForSource(source) : undefined,
    requiresReconnect: kind === 'mcp' && action !== 'get',
  }
}
