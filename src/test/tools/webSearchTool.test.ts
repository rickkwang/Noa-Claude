import { afterEach, beforeEach, expect, test } from 'bun:test'
import { WebSearchTool } from '../../tools/WebSearchTool/WebSearchTool.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { getAllBaseTools, getTools, getToolsForDefaultPreset } from '../../tools.js'

const envKeys = [
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_OPENAI',
  'OPENAI_BASE_URL',
  'NOA_CLAUDE_OPENAI_AUTH',
  'NOA_CLAUDE_WEB_SEARCH_BACKEND',
  'NOA_CLAUDE_WEB_SEARCH_URL',
  'NOA_CLAUDE_WEB_SEARCH_API_KEY',
] as const
const original = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))

beforeEach(() => {
  for (const key of envKeys) delete process.env[key]
})

afterEach(() => {
  for (const key of envKeys) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
})

test('WebSearch is disabled and omitted from the tool pool on third-party providers without a search backend', () => {
  process.env.ANTHROPIC_BASE_URL = 'https://api.minimaxi.com/anthropic'
  expect(WebSearchTool.isEnabled()).toBe(false)
  expect(getAllBaseTools().some(tool => tool.name === 'WebSearch')).toBe(true)
  expect(getTools(getEmptyToolPermissionContext()).some(tool => tool.name === 'WebSearch')).toBe(false)
  expect(getToolsForDefaultPreset()).not.toContain('WebSearch')

  delete process.env.ANTHROPIC_BASE_URL
  process.env.CLAUDE_CODE_USE_OPENAI = '1'
  expect(WebSearchTool.isEnabled()).toBe(false)
  expect(getTools(getEmptyToolPermissionContext()).some(tool => tool.name === 'WebSearch')).toBe(false)
  expect(getToolsForDefaultPreset()).not.toContain('WebSearch')
})

test('WebSearch remains enabled in the tool pool when a backend is configured', () => {
  process.env.ANTHROPIC_BASE_URL = 'https://api.minimaxi.com/anthropic'
  process.env.NOA_CLAUDE_WEB_SEARCH_BACKEND = 'searxng'
  process.env.NOA_CLAUDE_WEB_SEARCH_URL = 'http://localhost:8080/search'
  expect(WebSearchTool.isEnabled()).toBe(true)
  expect(getTools(getEmptyToolPermissionContext()).some(tool => tool.name === 'WebSearch')).toBe(true)
  expect(getToolsForDefaultPreset()).toContain('WebSearch')
})

test('WebSearch respects standard permission deny rules on supported providers', () => {
  const baseContext = getEmptyToolPermissionContext()
  expect(WebSearchTool.isEnabled()).toBe(true)
  expect(getTools(baseContext).some(tool => tool.name === 'WebSearch')).toBe(true)
  expect(
    getTools({
      ...baseContext,
      alwaysDenyRules: { userSettings: ['WebSearch'] },
    }).some(tool => tool.name === 'WebSearch'),
  ).toBe(false)
})

test('WebSearch on a custom Anthropic-compatible endpoint rejects the call with setup steps', async () => {
  process.env.ANTHROPIC_BASE_URL = 'https://api.minimaxi.com/anthropic'
  const result = await WebSearchTool.validateInput!({ query: 'bun release notes' })
  expect(result.result).toBe(false)
  expect(result.result === false && result.message).toContain('NOA_CLAUDE_WEB_SEARCH_BACKEND')
})
