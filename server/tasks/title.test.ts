import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Settings } from '../../shared/schema.ts'
import { agentRun } from '../../shared/settings.ts'
import { cleanTitle, titleInput, titlePrompt, titleRun } from './title.ts'

test('从 CLI 回复里取标题：去掉引号、Markdown、前缀和结尾标点', () => {
  assert.equal(cleanTitle('「修复登录页闪退」'), '修复登录页闪退')
  assert.equal(cleanTitle('\n# 标题：重构任务列表。\n解释……'), '重构任务列表')
  assert.equal(cleanTitle('**"Fix login crash"**'), 'Fix login crash')
  assert.equal(cleanTitle(''), '')
  assert.ok(cleanTitle('很'.repeat(60)).endsWith('…'))
})

test('起标题要有用户消息和 AI 回复', () => {
  const m = (role: 'user' | 'agent', text: string) => ({ role, text, step: '' }) as never
  assert.equal(titleInput({ messages: [m('user', '你好')] }), null)
  const got = titleInput({ messages: [m('user', '做个登录页'), m('agent', '好的，先看看结构')] })
  assert.deepEqual(got, { user: '做个登录页', reply: '好的，先看看结构' })
  assert.match(titlePrompt(got!), /## 用户\n做个登录页/)
})

test('起标题用谁：有全局弱档用它；没启用的跟着对话，点名了供应商的就用那家', () => {
  const settings = Settings.parse({
    defaultCli: 'claude',
    clis: { claude: { tiers: { low: { model: 'claude-low' } } }, codex: { tiers: { low: { model: 'codex-low' } } } },
    apis: [{ id: 'ds', name: 'DS', protocol: 'anthropic', baseUrl: 'https://a.example.com', models: ['big', 'small'] }],
  })
  const who = (s: Settings, started?: ReturnType<typeof agentRun>) => {
    const r = titleRun(s, started)
    return [r.cli, r.api, r.model]
  }
  // 老用户没启用全局三档：和以前一样，对话用哪个 CLI 就用它的低档，停用了才换默认的
  const codex = agentRun({ cli: 'codex', model: '' }, settings)
  assert.deepEqual(who(settings, codex), ['codex', '', 'codex-low'])
  const off = Settings.parse({ ...settings, clis: { ...settings.clis, codex: { enabled: false } } })
  assert.deepEqual(who(off, codex), ['claude', '', 'claude-low'])
  assert.deepEqual(who(settings), ['claude', '', 'claude-low'])
  // 对话点名了一家供应商：CLI 自己的低档不是那家的模型，用这一轮的
  const picked = agentRun({ cli: '', model: 'ds::big' }, settings)
  assert.deepEqual(who(settings, picked).slice(1), ['ds', 'big'])
  const on = Settings.parse({ ...settings, tiers: { low: { model: 'ds::small' } } })
  assert.deepEqual(who(on, codex).slice(1), ['ds', 'small'])
})
