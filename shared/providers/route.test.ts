/**
 * 供应商和 CLI 解绑：没指定 CLI 时用哪家、哪个 CLI、哪个模型；老配置（没启用全局三档、没写供应商的）和以前一样。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { Settings } from '../schema.ts'
import {
  agentCli,
  agentPermission,
  agentRun,
  roleArgs,
  runChanged,
  runCliSettings,
  runKeyOf,
  runModelName,
} from '../settings.ts'
import { chatCliOf } from '../tasks/chat-cli.ts'
import { withTaskModel } from '../tasks/run.ts'
import { losesAsk, noAskText } from './consent.ts'
import { liftTiers, pinnedCli } from './lift.ts'
import { cliMissingText, problemText } from './problem.ts'
import { agentRunWith, convRun, swapsNow } from './redirect.ts'
import { autoCli, clisForApi, routeRun, turnSettings, uniqueProvider } from './route.ts'
import { suggestTiers, tiersOn } from './tiers.ts'
import { providerChoices, refText, tierRows } from './view.ts'

const DS = {
  id: 'ds',
  name: 'DeepSeek',
  apiKey: 'your-api-key',
  protocol: 'openai-chat',
  endpoints: { 'openai-chat': '', anthropic: '' },
  models: ['deepseek-v4-pro', 'deepseek-flash'],
}
const OA = { id: 'oa', name: 'OpenAI', apiKey: 'your-api-key', protocol: 'openai-responses', models: ['gpt-6-astra'] }
const XAI = { id: 'xa', name: 'xAI Grok', apiKey: 'your-api-key', protocol: 'openai-chat', models: ['grok-5'] }
const make = (x: object = {}) => Settings.parse({ apis: [DS, OA, XAI], ...x })
const TIERS = { high: { model: 'ds::deepseek-v4-pro' }, low: { model: 'xa::grok-5', effort: 'high' } }

test('按协议自动配 CLI：Anthropic → Claude Code，Responses → Codex，只有 Chat → Pi；Command Code 不自动选', () => {
  assert.deepEqual(autoCli(['openai-chat', 'anthropic']), { cli: 'claude', protocol: 'anthropic' })
  assert.deepEqual(autoCli(['openai-chat', 'openai-responses']), { cli: 'codex', protocol: 'openai-responses' })
  assert.deepEqual(autoCli(['openai-chat']), { cli: 'pi', protocol: 'openai-chat' })
  assert.deepEqual(clisForApi(make().apis[2]).sort(), ['commandcode', 'pi'])
})

test('写了供应商的：没指定 CLI 按协议配，指定了就用指定的；这一轮的设置换成那一家', () => {
  const s = make()
  const run = agentRun({ cli: '', model: 'ds::deepseek-flash' }, s)
  assert.deepEqual([run.cli, run.api, run.model, run.problem], ['claude', 'ds', 'deepseek-flash', undefined])
  const cs = runCliSettings(s, run)
  assert.equal(cs.api?.protocol, 'anthropic')
  assert.ok(cs.env.some((e) => e.key === 'ANTHROPIC_BASE_URL' && e.value.includes('deepseek.com/anthropic')))
  // 原来的设置没被改
  assert.equal(s.clis.claude, undefined)
  const pi = agentRun({ cli: 'pi', model: 'ds::deepseek-flash' }, s)
  assert.deepEqual([pi.cli, pi.api, pi.model], ['pi', 'ds', 'deepseek/deepseek-flash'])
  assert.equal(runKeyOf(pi, s), 'ds::deepseek-flash')
  // 直连和记账用的名字不带 Pi 加的 `deepseek/`
  assert.equal(runModelName(pi, s), 'deepseek-flash')
  // 供应商上点名用 Pi
  const named = make({ apis: [{ ...DS, cli: 'pi' }] })
  assert.equal(agentRun({ cli: '', model: 'ds::deepseek-flash' }, named).cli, 'pi')
  // 同一个 CLI、同名模型，换了一家也算换了：等下一句的进程还连着原来那家
  const two = make({ apis: [DS, { ...DS, id: 'relay', name: '中转' }] })
  const at = (api: string) => agentRun({ cli: '', model: `${api}::deepseek-flash` }, two)
  assert.equal(at('ds').model, at('relay').model)
  assert.ok(runChanged(at('ds'), at('relay')))
  assert.ok(!runChanged(at('ds'), at('ds')))
})

test('用账号的写法：强制走账号，哪怕这个 CLI 平时绑着 API', () => {
  const s = make({ clis: { codex: { authMode: 'api', apiId: 'oa' } } })
  const run = agentRun({ cli: '', model: 'account:codex::gpt-6-sol' }, s)
  assert.deepEqual([run.cli, run.api, run.model], ['codex', '', 'gpt-6-sol'])
  assert.equal(runCliSettings(s, run).api, undefined)
  assert.equal(agentRun({ cli: 'codex', model: 'gpt-6-astra' }, s).api, 'oa')
})

test('选不了的说明白，不悄悄换', () => {
  const s = make()
  const why = (a: { cli: string; model: string }) => {
    const p = agentRun(a, s).problem
    return p && [p.kind, problemText(p, s)]
  }
  assert.equal(why({ cli: '', model: 'gone::m' })?.[0], 'provider-gone')
  assert.equal(why({ cli: '', model: 'ds::deepseek-v9' })?.[0], 'model-gone')
  assert.match(why({ cli: '', model: 'ds::deepseek-v9' })![1], /DeepSeek.*deepseek-v9/)
  assert.equal(why({ cli: 'codex', model: 'xa::grok-5' })?.[0], 'cli-mismatch')
  assert.equal(why({ cli: 'claude', model: 'account:codex::gpt-6-sol' })?.[0], 'cli-mismatch')
  // 配到的 CLI 没装：点名是谁、还能换谁
  const run = agentRun({ cli: '', model: 'xa::grok-5' }, s)
  assert.match(cliMissingText(run, s, 'missing', ['claude', 'commandcode']), /xAI Grok.*Pi.*Command Code/)
  assert.match(cliMissingText({ cli: 'claude', model: '' }, s, 'off'), /停用/)
})

test('全局三档：可以混着用几家；缺中档用弱档的补、标出来；强度跟着那一格走', () => {
  const s = make({ tiers: TIERS })
  assert.equal(tiersOn(s.tiers), true)
  const mid = agentRun({ cli: '', model: '@medium' }, s)
  assert.deepEqual([mid.cli, mid.api, mid.tier?.id, mid.effort], ['pi', 'xa', 'medium', 'high'])
  const rows = tierRows(s)
  assert.deepEqual(
    rows.map((r) => [r.tier, r.providerName, r.cli, r.filledFrom]),
    [
      ['high', 'DeepSeek', 'claude', undefined],
      ['medium', 'xAI Grok', 'pi', 'low'],
      ['low', 'xAI Grok', 'pi', undefined],
    ],
  )
  // 什么都没选 = 强档；设了默认用哪档就按它
  assert.equal(agentRun({ cli: '', model: '' }, s).model, 'deepseek-v4-pro')
  const low = make({ tiers: { ...TIERS, defaultModel: '@low' } })
  assert.equal(agentRun({ cli: '', model: '' }, low).api, 'xa')
})

test('点名了 CLI 的不受全局三档影响，用它自己的', () => {
  const s = make({ tiers: TIERS, clis: { codex: { tiers: { high: 'gpt-own', medium: {}, low: {} } } } })
  const run = agentRun({ cli: 'codex', model: '@high' }, s)
  assert.deepEqual([run.cli, run.model, run.api], ['codex', 'gpt-own', ''])
})

test('没启用全局三档、没写供应商的：原样返回同一份设置', () => {
  const s = make({ defaultCli: 'codex' })
  for (const model of ['', '@high', 'x'])
    assert.equal(
      turnSettings(
        s,
        routeRun({ cli: '', model }, s, () => 'codex'),
      ),
      s,
    )
  assert.equal(agentCli({ cli: '' }, s), 'codex')
})

test('对话上一轮用的 CLI：跑得了这家就留着（会话不断），跑不了才换；没启用全局三档时照旧', () => {
  const s = make({ tiers: TIERS })
  const role = { id: 'r', cli: '', model: '@high', effort: '' }
  const chat = { mode: 'chat', agentId: 'r', cli: '', model: '', effort: '' }
  const cliOf = (x: object, set = s) => agentRun(withTaskModel(role, { ...chat, ...x }), set).cli
  assert.equal(cliOf({ sessionCli: 'pi' }), 'pi')
  assert.equal(cliOf({ sessionCli: 'codex' }), 'claude')
  assert.equal(cliOf({ sessionCli: 'codex' }, make()), 'codex')
  // 对话只选了模型：角色固定的 CLI 不再算数
  const fixed = { ...role, cli: 'codex' }
  assert.equal(agentRun(withTaskModel(fixed, { ...chat, model: 'ds::deepseek-flash' }), s).cli, 'claude')
  assert.equal(agentRun(withTaskModel(fixed, chat), s).cli, 'codex')
})

test('两家的 provider 名一样时补上 id，免得在 CLI 的配置文件里互相盖掉', () => {
  const s = make({ apis: [DS, { ...DS, id: 'relay123', baseUrl: 'https://relay.example.com/v1' }] })
  assert.equal(uniqueProvider(s.apis, s.apis[1]), 'deepseek-relay123')
  assert.equal(uniqueProvider(make().apis, make().apis[0]), 'deepseek')
  assert.equal(agentRun({ cli: 'pi', model: 'relay123::deepseek-flash' }, s).model, 'deepseek-relay123/deepseek-flash')
})

test('预填三档：DeepSeek 没有中档留空；目录里一个都不认识时只填强档', () => {
  const s = make()
  assert.deepEqual(suggestTiers(s.apis[0]), { high: 'deepseek-v4-pro', medium: '', low: 'deepseek-flash' })
  const local = { ...s.apis[0], models: ['my-private-thing', 'other'] }
  assert.deepEqual(suggestTiers(local), { high: 'my-private-thing', medium: '', low: '' })
})

test('升级到全局三档：默认 CLI 走 API 的搬过去，搬前搬后算出来一样；账号登录的不动', () => {
  assert.equal(liftTiers(make()), undefined)
  const s = make({
    defaultCli: 'claude',
    clis: {
      claude: {
        authMode: 'api',
        apiId: 'ds',
        apiProtocol: 'anthropic',
        defaultModel: '@low',
        tiers: { high: 'deepseek-v4-pro', medium: { model: 'deepseek-flash', context: 200000 }, low: 'deepseek-flash' },
      },
    },
  })
  const next = liftTiers(s)!
  assert.equal(next.tiers.high.model, 'ds::deepseek-v4-pro')
  assert.equal(next.tiers.medium.context, 200000)
  assert.equal(next.tiers.defaultModel, '@low')
  assert.equal(next.apis[0].cli, undefined)
  assert.equal(liftTiers(next), undefined, '再跑一遍不动')
  assert.equal(liftTiers({ ...s, defaultCli: 'my-own-cli' }), undefined, '用户自己加的 CLI 迁移时还没读进来')
  // 用 Command Code 跑的：在供应商上点名，升级后还是它
  const cc = liftTiers(make({ defaultCli: 'commandcode', clis: { commandcode: { authMode: 'api', apiId: 'ds' } } }))!
  assert.equal(cc.apis[0].cli, 'commandcode')
  assert.equal(agentRun({ cli: '', model: '@high' }, cc).cli, 'commandcode')
  // 会话开在别的 CLI 里的老对话钉住，同一个 CLI 的不用钉
  assert.equal(pinnedCli({ cli: 'codex', model: '@high', autoCli: true }, s, next), 'codex')
  assert.equal(pinnedCli({ cli: 'claude', model: '@high', autoCli: true }, s, next), '')
})

test('临时改道：整家断了连别的模型一起换；备用也断了接着往下；互相指着不绕圈', () => {
  const s = make({ tiers: TIERS })
  const to = (model: string) => ({ cli: '', model })
  const at = ''
  const one = [{ from: 'ds::*', to: to('oa::gpt-6-astra'), at }]
  const run = agentRunWith({ cli: '', model: '@high' }, s, one)
  assert.deepEqual([run.cli, run.api, run.swapped], ['codex', 'oa', 'ds::deepseek-v4-pro'])
  assert.equal(agentRunWith({ cli: '', model: '@low' }, s, one).swapped, undefined)
  const two = [...one, { from: 'oa::*', to: to('xa::grok-5'), at }]
  assert.equal(agentRunWith({ cli: '', model: '@high' }, s, two).api, 'xa')
  const loop = [...one, { from: 'oa::*', to: to('ds::deepseek-flash'), at }]
  assert.equal(agentRunWith({ cli: '', model: '@high' }, s, loop).model, 'deepseek-flash')
  // 换到的备用断了又换回原来那个：就是原来那个，不再算改道（对话里写的是「换成 DeepSeek」，不能还在跑备用）
  const back = agentRunWith({ cli: '', model: '@high' }, s, [
    one[0],
    { from: 'oa::*', to: to('ds::deepseek-v4-pro'), at },
  ])
  assert.deepEqual([back.api, back.swapped], ['ds', undefined])
  // 输入框上方那一行：从用户选的写到现在在用的，中间断过的备用不单列；又换回来的不写
  assert.deepEqual(swapsNow(two, s), [{ from: 'ds::*', to: 'xa::grok-5' }])
  assert.deepEqual(swapsNow([one[0], { from: 'oa::*', to: to('ds::deepseek-v4-pro'), at }], s), [])
  // 对话：自己选的模型不动，改道清掉就原样换回去
  const none = { id: '', cli: '', model: '', effort: '' }
  const chat = { mode: 'chat', agentId: '', model: 'ds::deepseek-flash', sessionCli: 'claude' }
  assert.equal(convRun(none, { ...chat, quotaResume: { swaps: one } }, s).api, 'oa')
  assert.equal(chatCliOf({ ...chat, quotaResume: { swaps: one } }, undefined, s), 'codex')
  assert.equal(convRun(none, { ...chat, quotaResume: {} }, s).model, 'deepseek-flash')
})

test('选择器：每家的每个模型带上由谁跑；账号只列传进来的；显示名带供应商', () => {
  const s = make()
  const list = providerChoices(s, { codex: ['gpt-6-sol'] })
  assert.deepEqual(
    list.map((p) => [p.name, p.models[0].cli]),
    [
      ['DeepSeek', 'claude'],
      ['OpenAI', 'codex'],
      ['xAI Grok', 'pi'],
      ['Codex 账号', 'codex'],
    ],
  )
  assert.equal(list[3].models[0].ref, 'account:codex::gpt-6-sol')
  assert.equal(refText('ds::deepseek-flash', s), 'DeepSeek · deepseek-flash')
  assert.equal(refText('@high', s), '')
})

test('换供应商连带少了确认：要说明白；角色自己定了只读的、本来就跳过确认的不提醒', () => {
  const s = make()
  const ds = { cli: '', model: 'ds::deepseek-flash' }
  const xai = { cli: '', model: 'xa::grok-5' }
  assert.equal(noAskText(ds, s), '')
  assert.match(noAskText(xai, s), /Pi/)
  assert.ok(losesAsk(ds, xai, s))
  assert.ok(!losesAsk(xai, ds, s))
  assert.equal(noAskText({ ...xai, permission: 'readonly' }, s), '')
  const yolo = make({ clis: { claude: { permission: 'bypassPermissions' } } })
  assert.ok(!losesAsk(ds, xai, yolo))
  assert.equal(noAskText(ds, yolo), '')
})

test('角色写给原来那个 CLI 的权限档和额外参数，换了 CLI 就不带过去', () => {
  const s = make({ clis: { claude: { permission: 'default' } } })
  const role = { cli: 'claude', model: 'opus', permission: 'bypassPermissions', extraArgs: ['--chrome'] }
  assert.deepEqual(roleArgs(role, 'claude', s), ['--chrome'])
  assert.deepEqual(roleArgs(role, 'pi', s), [])
  // 临时改道只看角色算不出来，要把实际用的 CLI 传进去：Pi 没有 bypassPermissions 这一档
  assert.equal(agentPermission(role, s), 'bypassPermissions')
  assert.equal(agentPermission(role, s, 'pi'), 'full')
})
