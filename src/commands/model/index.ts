// @ts-nocheck
import type { Command } from '../../commands.js'
import { getMainLoopModel, renderModelName } from '../../utils/model/model.js'

export default {
  type: 'local-jsx',
  name: 'model',
  get description() {
    return `Set the AI model for Noa Claude (currently ${renderModelName(getMainLoopModel())})`
  },
  argumentHint: '[model]',
  get immediate() {
    return true
  },
  load: () => import('./model.js'),
} satisfies Command
