/**
 * 失败后「换个模型重试」：能选哪些模型、对话上改哪些字段、用角色的对话换的模型怎么生效。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultSettings } from '../settings.ts'
import { chatCliOf } from './chat-cli.ts'
import { retryModelChoices, retryModelPatch, withChildRun, withTaskModel } from './run.ts'

test('能选的模型：去掉正在用的那个，顺序照模型列表；空 id 不列', () => {
  const models = [{ id: 'a' }, { id: 'b' }, { id: '' }, { id: 'c' }]
  assert.deepEqual(
    retryModelChoices(models, 'b').map((m) => m.id),
    ['a', 'c'],
  )
  assert.deepEqual(retryModelChoices([{ id: 'only' }], 'only'), [])
})

test('换个模型重试：记成对话自己选的 CLI 和模型；原来的强度新模型支持就留着，不支持时清掉回到默认', () => {
  const chat = { effort: 'high' }
  assert.deepEqual(retryModelPatch(chat, { cli: 'codex', model: 'm2', efforts: ['low', 'high'] }), {
    cli: 'codex',
    model: 'm2',
    effort: 'high',
  })
  assert.deepEqual(retryModelPatch(chat, { cli: 'codex', model: 'm2', efforts: ['low'] }).effort, '')
  assert.deepEqual(retryModelPatch(chat, { cli: 'codex', model: 'm2' }).effort, 'high')
  assert.deepEqual(retryModelPatch({ effort: '' }, { cli: 'codex', model: 'm2', efforts: [] }).effort, '')
  // 选的是哪家的哪个模型：不点名 CLI，不然以后换到这个 CLI 跑不了的那家会报错
  assert.equal(retryModelPatch(chat, { cli: 'claude', model: 'ds::m2' }).cli, '')
})

test('用角色的对话：没选过时用角色的；选过的盖过角色，只对这个对话生效', () => {
  const role = { id: 'r', cli: 'claude', model: 'opus', effort: 'high' }
  const chat = { mode: 'chat', agentId: 'r', cli: '', model: '', effort: '' }
  assert.deepEqual(withTaskModel(role, chat), role)
  assert.deepEqual(withTaskModel(role, { ...chat, model: 'sonnet' }), { ...role, model: 'sonnet' })
  assert.deepEqual(withTaskModel(role, { ...chat, effort: 'low' }), { ...role, effort: 'low' })
  // 换到角色以外的 CLI：角色的模型、强度是另一家的，回到新 CLI 的默认
  assert.deepEqual(withTaskModel(role, { ...chat, cli: 'codex' }), { ...role, cli: 'codex', model: '', effort: '' })
  assert.deepEqual(withTaskModel(role, { ...chat, cli: 'codex', model: 'gpt' }).model, 'gpt')
  // 选了和角色一样的 CLI：照样用角色的模型
  assert.equal(withTaskModel(role, { ...chat, cli: 'claude' }).model, 'opus')
  // 跟随默认 CLI 的角色：CLI 用会话所在的，模型（多半是档位）照样用角色的
  const follow = { ...role, cli: '', model: '@high' }
  assert.deepEqual(withTaskModel(follow, { ...chat, sessionCli: 'codex' }), { ...follow, cli: 'codex', autoCli: true })
  assert.equal(withTaskModel(follow, { ...chat, cli: 'codex' }).model, '@high')
  // 别的对话、工作流不受影响
  assert.equal(withTaskModel(role, { ...chat, agentId: 'other' }), role)
  assert.equal(withTaskModel(role, { ...chat, mode: 'workflow' }), role)
})

test('不用角色的对话：CLI 选过用选的，没选用会话所在的；模型强度只看对话自己选的', () => {
  const none = { id: '', cli: '', model: '', effort: '' }
  const chat = { mode: 'chat', agentId: '', cli: '', model: 'm', effort: 'low', sessionCli: 'claude' }
  assert.deepEqual(withTaskModel(none, chat), { ...none, cli: 'claude', model: 'm', effort: 'low', autoCli: true })
  assert.equal(withTaskModel(none, { ...chat, cli: 'codex' }).cli, 'codex')
})

test('对话下一轮用的 CLI：用角色的对话换过 Agent 就是换过的那个（回复头、环境行照它写），没换过用角色的', () => {
  const s = { ...defaultSettings(), defaultCli: 'claude' }
  const role = { id: 'r1', cli: 'claude', model: 'claude-opus-5-5', effort: '' }
  const chat = { mode: 'chat', agentId: 'r1', cli: '', model: '', effort: '', sessionCli: 'claude' }
  assert.equal(chatCliOf(chat, role, s), 'claude')
  assert.equal(chatCliOf({ ...chat, cli: 'codex' }, role, s), 'codex')
  // 不用角色：对话选的、会话所在的、默认的依次取
  const bare = { mode: 'chat', agentId: '', cli: '', sessionCli: '' }
  assert.equal(chatCliOf(bare, undefined, s), 'claude')
  assert.equal(chatCliOf({ ...bare, sessionCli: 'pi' }, undefined, s), 'pi')
  assert.equal(chatCliOf({ ...bare, sessionCli: 'pi', cli: 'codex' }, undefined, s), 'codex')
  // 工作流节点跟着节点的角色走，没有单一的 CLI
  assert.equal(chatCliOf({ ...bare, mode: 'workflow' }, undefined, s), '')
})

test('父对话给子对话定的运行配置：换 CLI 不带走角色的模型；只定供应商模型时角色固定的 CLI 让位', () => {
  const role = { cli: 'codex', model: 'gpt', effort: 'high' }
  assert.equal(withChildRun(role, undefined), role)
  assert.equal(withChildRun(role, { cli: '', model: '', effort: '' }), role)
  assert.deepEqual(withChildRun(role, { cli: '', model: '', effort: 'low' }), { ...role, effort: 'low' })
  assert.deepEqual(withChildRun(role, { cli: 'claude', model: '', effort: '' }), {
    cli: 'claude',
    model: '',
    effort: '',
  })
  assert.deepEqual(withChildRun(role, { cli: '', model: 'ds::deepseek-v4-pro', effort: '' }), {
    cli: '',
    model: 'ds::deepseek-v4-pro',
    effort: '',
  })
})
