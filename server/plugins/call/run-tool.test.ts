/** 插件工具的执行外壳（ADR 0114）：面板对话和面板外的 Agent 共用，两边对「取消」的要求不一样。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { McpResult, McpTool } from '../sdk.ts'
import { runPluginTool } from './run-tool.ts'

const run = (tool: Partial<McpTool>, o: { signal?: AbortSignal; untilStopped?: boolean } = {}) =>
  runPluginTool({
    pluginId: 'demo',
    tool: { name: 'demo', description: '', inputSchema: {}, call: async () => ({ content: [] }), ...tool },
    args: {},
    signal: o.signal ?? new AbortController().signal,
    ctx: (signal) => ({ taskId: 't', callId: 'c', signal }),
    saveFull: async () => '',
    untilStopped: o.untilStopped,
  })
const text = (r: McpResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('|')

test('结构化结果旁边的提醒并进 tips：Claude Code 只看结构化的那份，不并就丢了；有图片的不动', async () => {
  const structuredContent = { ok: true, tips: ['原来的'] }
  const content = [
    { type: 'text' as const, text: '{"ok":true}' },
    { type: 'text' as const, text: '还有 2 处改动没撤回' },
  ]
  const { result } = await run({ call: async () => ({ content, structuredContent }) })
  assert.deepEqual(result.structuredContent, { ok: true, tips: ['原来的', '还有 2 处改动没撤回'] })
  assert.equal(result.content.length, 1)
  const image = { type: 'image' as const, data: 'AA==', mimeType: 'image/png' }
  const shot = await run({ call: async () => ({ content: [content[0]!, image], structuredContent }) })
  assert.equal(shot.result.structuredContent, undefined)
  assert.equal(shot.result.content.length, 2)
})

test('取消：面板对话里马上返回；面板外要等工具真的停下，不然下一个会撞上它', async () => {
  for (const untilStopped of [false, true]) {
    const ctl = new AbortController()
    let finish = () => {}
    // 不理会取消的工具
    const call = () =>
      new Promise<McpResult>((r) => (finish = () => r({ content: [{ type: 'text', text: '做完了' }] })))
    let over = false
    const out = run({ call }, { signal: ctl.signal, untilStopped }).finally(() => (over = true))
    ctl.abort(new Error('不要了'))
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(over, !untilStopped)
    finish()
    assert.equal(text((await out).result), untilStopped ? '做完了' : '不要了')
  }
  // 自己声明的时限到了，两边都不等
  const late = await run({ timeoutSec: 0.01, call: () => new Promise(() => {}) }, { untilStopped: true })
  assert.match(text(late.result), /超过 0\.01 秒没有完成，已取消/)
  let ran = false
  const dead = AbortSignal.abort(new Error('不要了'))
  const never = await run({ call: async () => ((ran = true), { content: [] }) }, { signal: dead })
  assert.deepEqual([ran, never.result.isError], [false, true])
})
