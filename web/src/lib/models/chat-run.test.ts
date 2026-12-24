/**
 * 选择器的「写法 ↔ 显示」：点了一项存什么、存着的（包括老对话的 Agent + 裸模型名）在列表里对应哪一项。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Settings } from '@shared/schema'
import { NO_PICK, pickCli, pickModel, runOfPick, shownRef, type ChatRun } from './chat-run'

const DS = {
  id: 'ds',
  name: 'DeepSeek',
  protocol: 'anthropic',
  apiKey: 'sk-xxxx',
  models: ['deepseek-v4-pro', 'deepseek-v4-flash'],
}
/** 默认 Agent 走账号；codex 也走账号 */
const accounts = Settings.parse({ defaultCli: 'claude', apis: [DS] })
/** claude 自己绑着 DeepSeek（4 期以前的配法） */
const bound = Settings.parse({
  defaultCli: 'claude',
  apis: [DS],
  clis: { claude: { authMode: 'api', apiId: 'ds', apiProtocol: 'anthropic' } },
})
const tiers = Settings.parse({ ...accounts, tiers: { high: { model: 'ds::deepseek-v4-pro' } } })

const shown = (pick: ChatRun, s: Settings) => {
  const run = runOfPick(pick, undefined, s)
  return shownRef(pick, run, run.model, s)
}

test('选了哪家的哪个模型：存下来不点名 Agent，列表里高亮的还是它', () => {
  const pick = pickModel('ds::deepseek-v4-flash', { cli: 'claude', hasRole: false }, accounts)
  assert.deepEqual(pick, { cli: '', model: 'ds::deepseek-v4-flash', effort: '' })
  assert.equal(shown(pick, accounts), 'ds::deepseek-v4-flash')
})

test('老对话存的是 Agent + 裸模型名：按那个 Agent 现在走的供应商或账号，对到列表里的那一项', () => {
  const old = { cli: 'claude', model: 'deepseek-v4-pro', effort: '' }
  assert.equal(shown(old, bound), 'ds::deepseek-v4-pro')
  assert.equal(shown({ cli: 'codex', model: 'gpt-x', effort: '' }, accounts), 'account:codex::gpt-x')
})

test('回到默认：没设三档又没有角色时记下现在的 Agent（以后换默认 Agent 不影响这个对话），设了三档就跟三档', () => {
  assert.equal(pickModel('', { cli: 'claude', hasRole: false }, accounts).cli, 'claude')
  assert.equal(pickModel('', { cli: 'claude', hasRole: false }, tiers).cli, '')
  assert.equal(pickModel('', { cli: 'claude', hasRole: true }, accounts).cli, '')
  assert.equal(shown(NO_PICK, tiers), '')
})

test('换 Agent：跑得了这家就只换 Agent；跑不了的模型和强度一起清掉，不把它带给别的 Agent 报错', () => {
  const pick = { cli: '', model: 'ds::deepseek-v4-pro', effort: 'high' }
  assert.deepEqual(pickCli('claude', pick, accounts), { ...pick, cli: 'claude' })
  // DeepSeek 这份只勾了 Anthropic 协议，codex 只认 OpenAI Responses
  assert.deepEqual(pickCli('codex', pick, accounts), { cli: 'codex', model: '', effort: '' })
})
