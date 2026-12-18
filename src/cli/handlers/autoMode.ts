// @ts-nocheck
/**
 * Auto mode subcommand handlers — dump default/merged classifier rules and
 * critique user-written rules. Dynamically imported when `claude auto-mode ...` runs.
 */

import { createInterface } from 'node:readline/promises'
import { errorMessage } from '../../utils/errors.js'
import {
  getMainLoopModel,
  parseUserSpecifiedModel,
} from '../../utils/model/model.js'
import {
  type AutoModeRules,
  buildDefaultExternalSystemPrompt,
  getDefaultExternalAutoModeRules,
} from '../../utils/permissions/yoloClassifier.js'
import {
  getAutoModeConfig,
  getSettingsFilePathForSource,
  getSettingsForSource,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import { sideQuery } from '../../utils/sideQuery.js'
import { jsonStringify } from '../../utils/slowOperations.js'

async function writeStdoutAndFlush(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(text, err => (err ? reject(err) : resolve()))
  })
}

async function writeRules(rules: AutoModeRules): Promise<void> {
  await writeStdoutAndFlush(jsonStringify(rules, null, 2) + '\n')
}

export async function autoModeDefaultsHandler(): Promise<void> {
  await writeRules(getDefaultExternalAutoModeRules())
}

/**
 * Dump the effective auto mode config: user settings where provided, external
 * defaults otherwise. User sections are shown verbatim — at runtime a literal
 * "$defaults" entry splices the built-in rules back in at that position (see
 * mergeWithDefaults in yoloClassifier); this dump does not expand it.
 */
export async function autoModeConfigHandler(): Promise<void> {
  const config = getAutoModeConfig()
  const defaults = getDefaultExternalAutoModeRules()
  await writeStdoutAndFlush(
    jsonStringify(
      {
        allow: config?.allow?.length ? config.allow : defaults.allow,
        soft_deny: config?.soft_deny?.length
          ? config.soft_deny
          : defaults.soft_deny,
        hard_deny: config?.hard_deny?.length
          ? config.hard_deny
          : defaults.hard_deny,
        environment: config?.environment?.length
          ? config.environment
          : defaults.environment,
        ...(config?.classifierModel && {
          classifierModel: config.classifierModel,
        }),
      },
      null,
      2,
    ) + '\n',
  )
}

export async function autoModeResetHandler(options?: {
  yes?: boolean
}): Promise<void> {
  const userSettings = getSettingsForSource('userSettings')
  const filePath = getSettingsFilePathForSource('userSettings')
  if (!userSettings || !(userSettings as Record<string, unknown>).autoMode) {
    await writeStdoutAndFlush(
      `No autoMode configuration found in ${filePath ?? 'user settings'}.\n`,
    )
    return
  }

  if (!options?.yes) {
    if (!process.stdin.isTTY) {
      process.stderr.write(
        'Refusing to reset autoMode without confirmation in non-interactive mode. Re-run with --yes to confirm.\n',
      )
      process.exitCode = 1
      return
    }
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    try {
      const answer = (
        await rl.question('Reset auto mode configuration to defaults? [y/N] ')
      )
        .trim()
        .toLowerCase()
      if (answer !== 'y' && answer !== 'yes') {
        await writeStdoutAndFlush('Cancelled.\n')
        return
      }
    } finally {
      rl.close()
    }
  }

  const { error } = updateSettingsForSource('userSettings', {
    autoMode: undefined,
  })
  if (error) {
    process.stderr.write(
      `Failed to reset auto mode configuration: ${errorMessage(error)}\n`,
    )
    process.exitCode = 1
    return
  }

  const remainingSources = (
    ['localSettings', 'flagSettings', 'policySettings'] as const
  ).filter(source => {
    const settings = getSettingsForSource(source)
    return Boolean(settings && (settings as Record<string, unknown>).autoMode)
  })
  const suffix =
    remainingSources.length > 0
      ? ` Note: autoMode is still configured in ${remainingSources.join(', ')}.`
      : ' Auto mode will use defaults.'
  await writeStdoutAndFlush(
    `Removed autoMode configuration from ${filePath ?? 'user settings'}.${suffix}\n`,
  )
}

const CRITIQUE_SYSTEM_PROMPT =
  'You are an expert reviewer of auto mode classifier rules for Noa Claude.\n' +
  '\n' +
  'Noa Claude has an "auto mode" that uses an AI classifier to decide whether ' +
  'tool calls should be auto-approved or require user confirmation. Users can ' +
  'write custom rules in four categories:\n' +
  '\n' +
  '- **allow**: Actions the classifier should auto-approve\n' +
  '- **soft_deny**: Actions the classifier should block unless the user clears them\n' +
  '- **hard_deny**: Actions the classifier should block unconditionally\n' +
  "- **environment**: Context about the user's setup that helps the classifier make decisions\n" +
  '\n' +
  "Your job is to critique the user's custom rules for clarity, completeness, " +
  'and potential issues. The classifier is an LLM that reads these rules as ' +
  'part of its system prompt.\n' +
  '\n' +
  'For each rule, evaluate:\n' +
  '1. **Clarity**: Is the rule unambiguous? Could the classifier misinterpret it?\n' +
  "2. **Completeness**: Are there gaps or edge cases the rule doesn't cover?\n" +
  '3. **Conflicts**: Do any of the rules conflict with each other?\n' +
  '4. **Actionability**: Is the rule specific enough for the classifier to act on?\n' +
  '\n' +
  'Be concise and constructive. Only comment on rules that could be improved. ' +
  'If all rules look good, say so.'

export async function autoModeCritiqueHandler(options: {
  model?: string
}): Promise<void> {
  const config = getAutoModeConfig()
  // A lone "$defaults" entry only splices the built-in defaults back in, so it
  // is not a custom rule (upstream y()).
  const hasCustomRules = [
    config?.allow,
    config?.soft_deny,
    config?.hard_deny,
    config?.environment,
  ].some(list => (list ?? []).some(rule => rule !== '$defaults'))

  if (!hasCustomRules) {
    process.stdout.write(
      'No custom auto mode rules found.\n\n' +
        'Add rules to your settings file under autoMode.{allow, soft_deny, hard_deny, environment}.\n' +
        'Run `claude auto-mode defaults` to see the default rules for reference.\n',
    )
    return
  }

  const model = options.model
    ? parseUserSpecifiedModel(options.model)
    : getMainLoopModel()

  const defaults = getDefaultExternalAutoModeRules()
  const classifierPrompt = buildDefaultExternalSystemPrompt()

  const userRulesSummary =
    formatRulesForCritique('allow', config?.allow ?? [], defaults.allow) +
    formatRulesForCritique(
      'soft_deny',
      config?.soft_deny ?? [],
      defaults.soft_deny,
    ) +
    formatRulesForCritique(
      'hard_deny',
      config?.hard_deny ?? [],
      defaults.hard_deny,
    ) +
    formatRulesForCritique(
      'environment',
      config?.environment ?? [],
      defaults.environment,
    )

  process.stdout.write('Analyzing your auto mode rules…\n\n')

  let response
  try {
    response = await sideQuery({
      querySource: 'auto_mode_critique',
      model,
      system: CRITIQUE_SYSTEM_PROMPT,
      skipSystemPromptPrefix: true,
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content:
            'Here is the full classifier system prompt that the auto mode classifier receives:\n\n' +
            '<classifier_system_prompt>\n' +
            classifierPrompt +
            '\n</classifier_system_prompt>\n\n' +
            "Here are the user's custom rules (each section header notes whether they replace or extend the defaults):\n\n" +
            userRulesSummary +
            '\nPlease critique these custom rules.',
        },
      ],
    })
  } catch (error) {
    process.stderr.write(
      'Failed to analyze rules: ' + errorMessage(error) + '\n',
    )
    process.exitCode = 1
    return
  }

  const textBlock = response.content.find(block => block.type === 'text')
  if (textBlock?.type === 'text') {
    process.stdout.write(textBlock.text + '\n')
  } else {
    process.stdout.write('No critique was generated. Please try again.\n')
  }
}

function formatRulesForCritique(
  section: string,
  userRules: string[],
  defaultRules: string[],
): string {
  const custom = userRules.filter(r => r !== '$defaults')
  if (custom.length === 0) return ''
  // A "$defaults" entry means the user's rules extend the defaults; otherwise
  // they replace them (upstream w()).
  const extend = custom.length !== userRules.length
  const customLines = custom.map(r => '- ' + r).join('\n')
  const defaultLines = defaultRules.map(r => '- ' + r).join('\n')
  return (
    '## ' +
    section +
    (extend
      ? ' (custom rules added alongside the defaults)\n'
      : ' (custom rules replacing defaults)\n') +
    'Custom:\n' +
    customLines +
    '\n\n' +
    (extend ? 'Defaults also in effect:\n' : 'Defaults being replaced:\n') +
    defaultLines +
    '\n\n'
  )
}
