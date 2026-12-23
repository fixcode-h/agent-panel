/**
 * 端到端测试分片：协调器收起插件工具（ADR 0085）——插件在工具上写了 deferFor 的，协调器的清单里没有、经 more_tools 能调到；
 * 全能对话、子对话、协调器派出的子任务、工作流节点的清单一个不少。旧会话在插件改成收起之后接着用，补一句怎么调。
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runShard } from './harness.mjs'

const MANIFEST = {
  id: 'demo',
  name: '示例插件',
  version: '1.0.0',
  api: 8,
  server: 'server.mjs',
  mcpServers: ['demo'],
  toolNames: { demo_status: '看状态', demo_set: '改属性' },
  settings: [{ key: 'defer', type: 'boolean', label: '收起来', default: false }],
}

// 参数 defer 开着才写 deferFor：先关后开，等于插件从旧版升级到会收起工具的版本
const SERVER = `const tool = (name, more) => ({
  name,
  description: name + ' 的完整说明',
  inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
  guide: { title: name, summary: name + ' 的作用', useWhen: '测试' },
  call: async (args) => ({ content: [{ type: 'text', text: name + ' 收到 ' + JSON.stringify(args) }] }),
  ...more,
})
export default (ctx) => ({
  tools: (run) => ({
    servers: [{
      name: 'demo',
      summary: '示例',
      tools: () => [tool('demo_status'), tool('demo_set', ctx.config().defer ? { deferFor: ['coordinate'] } : {})],
    }],
    ...(!run.resume && { hint: 'DEMO_HINT 模式=' + (run.parentMode ?? '没有') }),
  }),
})
`

await runShard('协调器收起插件工具', async (api) => {
  const { call, waitDone, waitFor, step, setupBase, tmp, log, readLog } = api
  const { project, agent } = await setupBase()
  const dir = path.join(tmp, 'demo-plugin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(MANIFEST))
  writeFileSync(path.join(dir, 'server.mjs'), SERVER)
  const { token } = await call('POST', '/plugins/install/dir', { dir })
  await call('POST', '/plugins/install/confirm', { token })
  const setPlugin = (defer) => call('PUT', '/plugins/demo', { enabled: true, config: { defer } })
  writeFileSync(`${log}.tools-on`, '')

  const role = (name, more) => agent({ name, cli: 'claude', ...more })
  const lead = await role('统筹', { canDelegate: true, parentMode: 'coordinate' })
  const solo = await role('全能', { canDelegate: true, parentMode: 'solo' })
  const worker = await role('干活')
  const open = async (agentId, prompt, more = {}) =>
    waitDone((await call('POST', '/tasks', { projectId: project.id, mode: 'agent', agentId, prompt, ...more })).id)
  /** 派出的子任务：它的提示词里也带着用户原来那句话 */
  const isHelper = (r) => r.input.includes('派出的子 Agent')
  /** 对话自己的提示词里带这个标记的最近一轮拿到的清单 */
  const seen = (mark) => {
    const x = readLog(`${log}.tools`).findLast((r) => r.input.includes(mark) && !isHelper(r))
    assert.ok(x, `没有带「${mark}」的那一轮`)
    return x
  }
  const calls = () => readLog(`${log}.plugin`)
  const FULL = ['demo_status', 'demo_set']

  // ---- 插件还没收：协调器也全部直接列出（旧插件装在新面板上就是这样） ----
  await setPlugin(false)
  const old = await open(lead.id, 'OLD_TALK 看一下')
  assert.deepEqual(seen('OLD_TALK').servers.demo, FULL)
  assert.doesNotMatch(seen('OLD_TALK').more, /demo\//)
  step('插件没写 deferFor：协调器的清单和以前一样')

  // ---- 收起来 ----
  await setPlugin(true)
  const viaMore = { tool: 'more_tools', args: { name: 'demo/demo_set', arguments: { target: 'A' } } }
  const usage = { tool: 'more_tools', args: { name: 'demo/demo_set' } }
  const t = await open(lead.id, `LEAD_TALK SPAWN_NO_SUMMARY PLUGIN_TRY:${JSON.stringify([usage, viaMore])}`)
  const lists = seen('LEAD_TALK')
  assert.deepEqual(lists.servers.demo, ['demo_status'])
  assert.match(lists.more, /demo\/demo_set（demo_set：demo_set 的作用）/)
  assert.match(lists.input, /DEMO_HINT 模式=coordinate/)
  assert.match(calls()[0].text, /demo_set 的完整说明[\s\S]*"target"/)
  assert.equal(calls()[1].text, 'demo_set 收到 {"target":"A"}')
  const rows = t.messages.flatMap((m) => m.tools ?? []).filter((x) => x.name === 'MCP')
  const row = rows.find((x) => x.label === 'demo · demo_set')
  assert.ok(row, `对话里应该有「demo · demo_set」那一行：${JSON.stringify(rows.map((x) => x.label))}`)
  assert.deepEqual(JSON.parse(row.input), { target: 'A' })
  step('协调器：清单里没有收起来的工具，经 more_tools 能查用法、能调到，对话里显示成插件工具本身')

  const helper = await waitFor(async () => readLog(`${log}.tools`).find(isHelper), {
    label: '子任务跑过',
    timeout: 20000,
  })
  assert.deepEqual(helper.servers.demo, FULL)
  await open(solo.id, 'SOLO_TALK 看一下')
  await open(worker.id, 'KID_TALK 看一下', { parentTaskId: t.id })
  await call('POST', '/tasks', { projectId: project.id, mode: 'workflow', prompt: 'FLOW_TALK 做一下' })
  await waitFor(async () => readLog(`${log}.tools`).some((r) => r.input.includes('FLOW_TALK')), {
    label: '工作流节点跑过',
    timeout: 20000,
  })
  const want = { SOLO_TALK: 'solo', KID_TALK: '没有', FLOW_TALK: '没有' }
  for (const [mark, mode] of Object.entries(want)) {
    const x = seen(mark)
    assert.deepEqual(x.servers.demo, FULL, mark)
    assert.doesNotMatch(x.more, /demo\//, mark)
    assert.ok(x.input.includes(`DEMO_HINT 模式=${mode}`), `${mark}：${/DEMO_HINT.*/.exec(x.input)?.[0]}`)
  }
  step('全能对话、子对话、协调器派出的子任务、工作流节点：清单一个不少')

  // 设置 →「MCP」的自检按同一套规则现算
  const check = async (kind, agentId = '') => {
    const body = { projectId: project.id, agentId, cli: 'claude', kind }
    const { count, deferred = 0 } = (await call('POST', '/mcp-catalog/check', body)).rows.find(
      (r) => r.server === 'demo',
    )
    return [count, deferred]
  }
  assert.deepEqual(await check('parent', lead.id), [2, 1])
  // 没选角色：和真开对话一样看项目的默认角色，没有默认角色的对话不能分派子对话、什么都不收
  for (const [id, want] of [
    ['', 0],
    [solo.id, 0],
    [lead.id, 1],
  ]) {
    await call('PUT', `/projects/${project.id}`, { ...project, defaultAgentId: id })
    assert.deepEqual(await check('parent'), [2, want], `项目的默认角色：${id || '没有'}`)
  }
  assert.deepEqual(await check('parent', solo.id), [2, 0])
  for (const kind of ['child', 'helper', 'node', 'chat']) assert.deepEqual(await check(kind, lead.id), [2, 0], kind)
  step('设置里的自检：只有协调器那一种写着收进 more_tools')

  // ---- 旧会话接着用 ----
  const say = async (text) => {
    await call('POST', `/tasks/${old.id}/messages`, { text })
    await waitFor(() => readLog(`${log}.tools`).some((r) => r.input.includes(text)), { label: text, timeout: 20000 })
    await waitDone(old.id)
    const x = seen(text)
    assert.equal(x.resume, true, '接着原来的会话')
    return x
  }
  const moved = await say('AFTER_UPGRADE 接着做')
  assert.deepEqual(moved.servers.demo, ['demo_status'])
  assert.match(moved.input, /插件服务 demo 的一部分工具现在不直接列出，收在 more_tools 里/)
  assert.doesNotMatch((await say('SECOND_TURN 再接着做')).input, /现在不直接列出/)
  await setPlugin(false)
  const back = await say('SHOW_AGAIN 又改回来')
  assert.deepEqual(back.servers.demo, FULL)
  assert.match(back.input, /插件服务 demo 的工具现在又都直接列出了/)
  step('旧会话接着用：清单和说明一起变，只说一次')
})
