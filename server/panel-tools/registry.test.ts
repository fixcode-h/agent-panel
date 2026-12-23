import assert from 'node:assert/strict'
import test from 'node:test'
import { BugCase } from '../../shared/bug/diagnosis-schema.ts'
import type { Orchestra } from '../../shared/engine/host.ts'
import { PANEL_TOOL_NAMES } from '../../shared/panel-tools.ts'
import { AUDIENCE_REPS } from '../mcp-catalog/audiences.ts'
import { panelToolCosts } from '../mcp-catalog/panel.ts'
import { callOrchTool, findTool, orchTools, PANEL_TOOLS, toolHint, waitsLong } from './registry.ts'

const ok = () => ({ ok: true, info: '' })
// 能力全开的调用者：每个条目的 when 都至少在一种身份下为真，这里用来核对定义本身
const ALL = {
  self: 'n1',
  common: [],
  team: true,
  canSpawn: true,
  plans: true,
  planning: true,
  coordinator: true,
  capabilities: true,
  inlineEdit: true,
  child: true,
  claims: true,
  canBackground: true,
  canSubmit: true,
  canBeginEdit: true,
  parentOf: true,
  peers: true,
  sharedState: true,
  ueBuild: 'parent',
  lessons: { find: async () => '', record: ok },
  experience: { find: async () => '', record: ok },
  p4Split: ok,
  cherryPick: ok,
  askPush: ok,
  endTurn: ok,
  requestUserAction: ok,
  diagnose: ok,
  remember: ok,
  submitResult: ok,
  submitVerdict: ok,
} as unknown as Orchestra

test('面板工具注册表：名字都登记过、定义的名字和条目一致、同名的几份不会同时给，执行按名字（含旧名字）找条目', async () => {
  const known = new Set<string>(PANEL_TOOL_NAMES)
  for (const t of PANEL_TOOLS) {
    // 不登记的话对话里会露出原始工具名（shared/panel-tools.ts）
    for (const n of [t.name, ...(t.aliases ?? [])]) assert.ok(known.has(n), `${n} 没登记进 PANEL_TOOL_NAMES`)
    for (const o of [ALL, { ...ALL, ueBuild: 'child', isolated: false } as Orchestra])
      if (t.def && t.when(o)) assert.equal(t.def(o).name, t.name)
  }
  // request_build 有父对话、子对话两份：条件互斥，任何身份的清单里都不会出现两次
  for (const ueBuild of ['', 'child', 'parent'] as const)
    for (const isolated of [true, false]) {
      const names = orchTools({ ...ALL, ueBuild, isolated } as Orchestra).map((x) => x.name)
      assert.equal(new Set(names).size, names.length, `ueBuild=${ueBuild} isolated=${isolated} 的清单有重名`)
    }
  // 说明只在给了这个工具时出现：没有后台命令就不提 run_background
  assert.match(toolHint(ALL, 'run_background', 'conv'), /run_background/)
  assert.equal(toolHint({ ...ALL, canBackground: false } as Orchestra, 'run_background', 'conv'), '')
  // 旧名字照样执行（保活的旧进程还拿着旧清单），只认调用的旧工具不列出
  assert.equal(findTool('submit_build'), findTool('submit_merge'))
  assert.ok(!orchTools(ALL).some((x) => x.name === 'start_plan' || x.name === 'submit_build' || x.name === 'dispatch'))
  assert.match((await callOrchTool(ALL, 'start_plan', {})).content[0].text, /start_workflow/)
  assert.deepEqual(await callOrchTool(ALL, '没有的', {}), {
    content: [{ type: 'text', text: '没有这个工具：没有的' }],
    isError: true,
  })
})

/**
 * MCP 工具规范（ADR 0067）：面板工具的数量只许变少。每个工具的定义每轮都整份进上下文，
 * 加一个工具前先过 ADR 0067 的准入；真要加，在同一个提交里改下面的数，并在提交说明里写清准入理由
 */
// 含 knowledge_lookup / knowledge_record 取代的四个旧名字（保留一个版本，ADR 0066）：旧名字删掉时这几个数跟着减
// vcs_status（2026-11-26 复盘 §5-5）给对话和节点各加 1：准入理由见 server/panel-tools/vcs-status.ts 开头
const TOOL_COUNT_CAP: Record<string, number> = { parent: 44, child: 32, helper: 13, node: 24, chat: 4 }
// 定义长度不再设上限（用户 2026-11-30：超了就超了，说明写全比压字数重要）

test('MCP 工具规范：面板工具的名字、个数不超规范（ADR 0067）', () => {
  for (const [aud, o] of Object.entries(AUDIENCE_REPS)) {
    const defs = orchTools(o)
    assert.ok(
      defs.length <= TOOL_COUNT_CAP[aud],
      `${aud} 拿到 ${defs.length} 个面板工具，超过 ${TOOL_COUNT_CAP[aud]}：先按 ADR 0067 判断能不能并进已有工具`,
    )
    for (const d of defs) {
      assert.match(d.name, /^[a-z][a-z0-9_]{2,29}$/, `${d.name}：工具名用小写下划线，不超过 30 个字符`)
    }
  }
})

// 两个工具的参数表原来各带一整份档案字段：37 个一字不差，每次请求多占约 5600 token（2026-12-23）
test('Bug 档案字段只在 update_bug_case 里声明：submit_diagnosis 只留档案里没有的几项，档案里能写的都有地方写', () => {
  const props = (name: string) => {
    const def = findTool(name)!.def!(ALL) as { inputSchema: { properties: object; additionalProperties?: boolean } }
    assert.notEqual(def.inputSchema.additionalProperties, false, '旧会话直接带着档案字段调的照收')
    return Object.keys(def.inputSchema.properties)
  }
  assert.deepEqual(props('submit_diagnosis'), ['phase', 'whatChanged', 'fromChat', 'answers'])
  // 面板自己记的不给 Agent 写
  const panel = ['rejects', 'noted', 'updatedAt', 'relapseOf', 'relapses']
  const writable = Object.keys(BugCase.shape).filter((k) => !panel.includes(k))
  assert.deepEqual(props('update_bug_case').sort(), writable.sort())
  // scripts/prompt-budget.mjs 打印的数从这里来
  const child = panelToolCosts().find((x) => x.kind === 'child')!
  const cost = (name: string) => child.tools.find((x) => x.name === name)!.tokens
  assert.ok(cost('submit_diagnosis') < cost('update_bug_case') / 4)
  assert.equal(
    child.tokens,
    child.tools.reduce((n, x) => n + x.tokens, 0),
  )
})

test('自建工具各自列成 tool_<id>：跟在面板工具后面，按名字执行时走 custom_tool 的运行，等待照 custom_tool', async () => {
  const calls: unknown[] = []
  const o = {
    ...ALL,
    customTools: {
      hint: '',
      tools: [
        {
          name: 'tool_lua_check',
          title: 'Lua 检查',
          description: 'x',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      call: async (req: unknown) => (calls.push(req), { text: 'Lua 检查 lua-check · 退出码 0 · 1s · 成功' }),
    },
  } as unknown as Orchestra
  const names = orchTools(o).map((x) => x.name)
  assert.equal(names.at(-1), 'tool_lua_check')
  assert.ok(names.includes('custom_tool'))
  const r = await callOrchTool(o, 'tool_lua_check', { files: 'a.lua' })
  assert.match(r.content[0].text, /成功/)
  assert.deepEqual(calls, [{ action: 'run', id: 'lua-check', args: { files: 'a.lua' } }])
  assert.ok(waitsLong('tool_lua_check'))
  // 没挂自建工具的调用者：说清楚用不了，不当成没有这个工具
  assert.match((await callOrchTool(ALL, 'tool_lua_check', {})).content[0].text, /用不了自建工具/)
})
