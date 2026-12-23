/**
 * 协调器经 more_tools 调收起来的插件工具（ADR 0085）：对话里的工具行、钩子拿到的都和直接调一样；
 * 续接的旧会话在收起来的服务变了时补一句说明。运行：npx tsx --test server/exec/plugin-deferred.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { getCli } from '../../shared/clis.ts'
import type { HookAnswer, HookFacts } from '../../shared/hooks/index.ts'
import { setInstalledPlugins } from '../../shared/plugins/index.ts'
import { PluginManifest } from '../../shared/plugins/types.ts'
import { nextSent, rememberSent, rememberSystem } from '../../shared/prompt/delta.ts'
import type { Task } from '../../shared/schema.ts'
import { answerHook } from '../hooks/bridge.ts'
import { claudeParser, commandCodeParser, type CliEvent } from './parsers.ts'
import { deferredNote } from './plugin-run.ts'
import { mcpRow } from './rpc/codex-items.ts'

test.before(() =>
  setInstalledPlugins([PluginManifest.parse({ id: 'ue', name: 'UE', version: '1.0.0', mcpServers: ['ue'] }) as never]),
)
test.after(() => setInstalledPlugins([]))

const args = { target: 'Light', code: 'x'.repeat(30_000) }
const viaMore = { name: 'ue/ue_editor', arguments: args }
const rowOf = (out: CliEvent[]) => {
  const ev = out.find((x) => x.type === 'tool')!
  assert.equal(ev.type, 'tool')
  return ev.type === 'tool' ? ev : undefined!
}

test('工具行：各家 CLI 经 more_tools 调插件工具，记成和直接调一样的一行', () => {
  const claude = (name: string, input: unknown) =>
    rowOf(
      claudeParser('/p')({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c1', name, input }] } }),
    )
  const want = claude('mcp__ue__ue_editor', args)
  assert.equal(want.tool.label, 'ue · ue_editor')
  assert.deepEqual(claude('mcp__panel__more_tools', viaMore), want)
  // 名字里有 edit 也不会被当成 CLI 自己的改文件工具
  const generic = rowOf(
    commandCodeParser('/p')({
      type: 'event',
      event: { type: 'tool_queued', toolCallId: 'c1', toolName: 'more_tools', input: viaMore },
    }),
  )
  assert.deepEqual(generic, want)
  const codex = (server: string, tool: string, a: unknown) =>
    mcpRow({ server, tool, arguments: a, status: 'completed' })
  assert.deepEqual(codex('panel', 'more_tools', viaMore), codex('ue', 'ue_editor', args))
})

test('工具行：只查用法、面板自己的工具照旧显示 more_tools 那一行', () => {
  for (const input of [{ name: 'ue/ue_editor' }, { name: 'list_peers', arguments: {} }])
    assert.equal(mcpRow({ server: 'panel', tool: 'more_tools', arguments: input }).label, 'panel · more_tools')
})

test('钩子：经 more_tools 调的插件工具按插件工具本身交给守卫和插件的钩子，改写的输入装回去', async () => {
  let got: HookFacts['tool']
  const ask = (input: unknown, answer: HookAnswer = {}) =>
    answerHook({ spec: getCli('claude')!.hooks!, on: async (_e, f) => ((got = f.tool), answer) }, 'tool.before', {
      hook_event_name: 'PreToolUse',
      tool_name: 'mcp__panel__more_tools',
      tool_input: input,
      tool_use_id: 'c1',
    })
  const small = { name: 'ue/ue_lua', arguments: { code: 'print(1)' } }
  await ask(small)
  assert.equal(got?.name, 'mcp__ue__ue_lua')
  assert.equal(got?.kind, 'any')
  assert.equal(got?.panel, undefined)
  assert.equal(got?.id, 'c1')
  assert.deepEqual(got?.input, { code: 'print(1)' })
  const r = await ask(small, { rewrite: { code: 'print(2)' } })
  assert.deepEqual(r.rewrite, { name: 'ue/ue_lua', arguments: { code: 'print(2)' } })
  // 面板自己收起来的工具不动
  await ask({ name: 'list_peers', arguments: {} })
  assert.equal(got?.panel, 'more_tools')
})

const ue = { name: 'ue', more: {} }

test('旧会话接着用：收起来的服务变了补一句，说过就不再说；没有收起来的一个字不多', () => {
  const task: Pick<Task, 'promptSent'> = {}
  assert.equal(deferredNote(task, 'a', true, [{ name: 'ue' }]), '')
  assert.equal(task.promptSent, undefined, '没有收起来的不写记录')
  // 升级之后第一次续接
  const note = deferredNote(task, 'a', true, [ue])
  assert.match(note, /^【面板】插件服务 ue 的一部分工具从现在起不直接列出/)
  assert.match(note, /name 写「服务\/工具」（ue\/…）/)
  assert.equal(deferredNote(task, 'a', true, [ue]), '')
  // 每轮记段落指纹、记系统提示词都不丢这一份
  task.promptSent = rememberSent(task.promptSent, 'a', nextSent(['## 规则\n甲'], 's1', false, undefined))
  task.promptSent = rememberSystem(task.promptSent, 'a', { session: 's1', now: {} })
  assert.equal(deferredNote(task, 'a', true, [ue]), '')
  // 这一轮插件没挂上（出错、项目里关掉了）：不能说成「又直接列出了」
  assert.equal(deferredNote(task, 'a', true, []), '')
  assert.equal(deferredNote(task, 'a', true, [ue]), '')
  // 换成全能、设置里改回全部直接带
  assert.match(deferredNote(task, 'a', true, [{ name: 'ue' }]), /ue 的工具现在又都直接列出了/)
  assert.equal(task.promptSent?.a?.plugins, undefined)
  assert.equal(task.promptSent?.a?.session, 's1', '别的记录还在')
})

test('新会话不补：用法说明本来就是现在这一版；只记下来，续接时不再说', () => {
  const task: Pick<Task, 'promptSent'> = {}
  assert.equal(deferredNote(task, 'a', false, [ue]), '')
  assert.equal(deferredNote(task, 'a', true, [ue]), '')
})
