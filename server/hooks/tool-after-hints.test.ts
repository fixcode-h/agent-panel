import assert from 'node:assert/strict'
import test from 'node:test'
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { ToolUse } from '../../shared/schema.ts'
import { argHint, ideProjectHint, loopHint, panelFaultHint, type ArgHintDeps } from './tool-after-hints.ts'
import { ideProjectOf } from '../mcp-catalog/ide-project.ts'

const LUA_CODE = [
  { name: 'action', type: 'search | files | outline | references', required: true as const },
  { name: 'query', type: 'string' },
  { name: 'project', type: 'string' },
]
const deps: ArgHintDeps = {
  servers: async () => [
    { server: 'idea', names: ['lua_code', 'execute_tool', 'search_in_files_by_text'] },
    { server: 'uetovs', names: ['search_symbols'] },
  ],
  params: async (server, tool) => (server === 'idea' && tool === 'lua_code' ? LUA_CODE : undefined),
}
const call = (name: string, output: string, input: Record<string, unknown> = {}, failed: boolean | undefined = true) =>
  ({ tool: { kind: 'any', name, input, path: '', paths: [], result: { output, failed } } }) as HookFacts

test('参数传错：按缓存的参数表把真实参数补给模型，不按 CLI 写分支认工具名', async () => {
  const text = await argHint(
    't1',
    call('mcp__idea__lua_code', '{"error":"invalid_argument","message":"未知参数 projectPath"}'),
    deps,
  )
  assert.match(text, /idea 服务的 `lua_code` 报参数不对/)
  assert.match(text, /action（必填）：search \| files \| outline \| references、query：string、project：string/)
  assert.match(text, /不要换个值原样再试/)
  // 同一个对话同一个工具只补一次；别的对话照样补
  assert.equal(await argHint('t1', call('mcp__idea__lua_code', 'Unknown argument: projectPath'), deps), '')
  assert.match(await argHint('t2', call('idea_lua_code', 'Unknown argument: x'), deps), /`lua_code`/)
  // 经仅路由器的 execute_tool 转调：认出 command 里的工具
  const routed = await argHint(
    't3',
    call('mcp__idea__execute_tool', 'Unknown parameter: foo', { command: 'lua_code --foo 1' }),
    deps,
  )
  assert.match(routed, /`lua_code`[^\n]*action（必填）[^\n]*lua_code --参数名 值/)
})

test('参数传错：没有参数表时让它照报错改；成功的、不是参数错的、面板自己的工具不管', async () => {
  assert.match(
    await argHint('t4', call('mcp__uetovs__search_symbols', 'MCP error -32602: Invalid arguments'), deps),
    /先加载这个工具的说明/,
  )
  assert.equal(await argHint('t5', call('mcp__idea__lua_code', 'Unknown argument', {}, false), deps), '')
  assert.equal(await argHint('t5', call('mcp__idea__lua_code', 'timeout'), deps), '')
  const panel = call('mcp__panel-1__set_plan', 'Unknown argument')
  panel.tool!.panel = 'set_plan'
  assert.equal(await argHint('t5', panel, deps), '')
})

test('原地打转：同一条命令连续失败到次数提醒一次，成功清零', () => {
  const sh = (failed: boolean) =>
    ({
      tool: {
        kind: 'shell',
        name: 'Bash',
        input: { command: 'npm test' },
        path: '',
        paths: [],
        result: { output: '', failed },
      },
    }) as HookFacts
  assert.equal(loopHint('l1', sh(true), 2), '')
  assert.match(loopHint('l1', sh(true), 2), /连续失败 2 次/)
  loopHint('l1', sh(false), 2)
  assert.equal(loopHint('l1', sh(true), 2), '')
})

const noProject = (paths: string[]) =>
  'Unable to determine the target project for the current MCP tool call.\n Currently open projects: ' +
  JSON.stringify({ projects: paths.map((path) => ({ path })) })

test('IDE 定不了项目：按工作目录挑出 projectPath 让 Agent 带上重调并记下；挑不出来列编号问用户', async () => {
  const d = { servers: deps.servers, projectId: 'p1', dirs: ['G:/P4/ws', 'G:/P4/ws'] }
  const out = noProject(['G:/P4/ws/Project', 'D:/Other'])
  const text = await ideProjectHint('i1', call('mcp__idea__lua_code', out, { action: 'search' }), d)
  assert.match(text, /对上的是 `G:\/P4\/ws\/Project`[^\n]*`projectPath`=`G:\/P4\/ws\/Project` 原样重调/)
  assert.equal(ideProjectOf('p1', 'idea'), 'G:/P4/ws/Project')
  // 同一句一个对话只说一次
  assert.equal(await ideProjectHint('i1', call('mcp__idea__lua_code', out), d), '')
  // 经 execute_tool 转调：写明 command 里加 --projectPath
  assert.match(
    await ideProjectHint('i2', call('mcp__idea__execute_tool', out, { command: 'lua_code --action search' }), d),
    /command 里加 `--projectPath "G:\/P4\/ws\/Project"`/,
  )
  // 带着挑出来的路径还失败：忘掉，交给用户选，不让它重试同一个
  const again = await ideProjectHint('i3', call('mcp__idea__lua_code', out, { projectPath: 'G:/P4/ws/Project' }), d)
  assert.match(again, /停下来把这个编号列表给用户/)
  assert.match(again, /1\. D:\/Other/)
  assert.equal(ideProjectOf('p1', 'idea'), undefined)
  // 工作目录下有两个项目：列这两个问用户
  const many = await ideProjectHint('i4', call('mcp__idea__lua_code', noProject(['G:/P4/ws/A', 'G:/P4/ws/B'])), d)
  assert.match(many, /1\. G:\/P4\/ws\/A\n2\. G:\/P4\/ws\/B/)
  // 别的报错、成功的结果不管
  assert.equal(await ideProjectHint('i5', call('mcp__idea__lua_code', '{"error":"indexing"}'), d), '')
  assert.equal(await ideProjectHint('i6', call('mcp__idea__lua_code', out, {}, false), d), '')
})

test('面板工具连着失败：同一个工具第 3 次给一次提示、第 4 次不重复，成功一次清零，业务失败不算也不清', () => {
  const run = (id: string, tool: string, output: string, failed = true, refused = false) =>
    panelFaultHint(
      id,
      {
        kind: 'other',
        name: 'MCP',
        label: `panel · ${tool}`,
        detail: '',
        output,
        ...(failed && { failed }),
      } as ToolUse,
      () => refused,
    )
  const broken = '面板出错，这一步没有做成：disk full'
  assert.equal(run('f1', 'find', broken), undefined)
  assert.equal(run('f1', 'find', broken), undefined)
  // 夹着一次参数写错：不算面板故障，也不算好了
  assert.equal(run('f1', 'find', '参数不对：action 写错了'), undefined)
  const hit = run('f1', 'find', broken)
  assert.deepEqual(hit?.tools, ['find'])
  assert.equal(hit?.n, 3)
  assert.match(hit!.tip, /`find`.*连着 3 次.*disk full/s)
  assert.match(hit!.tip, /不要再重试.*换个.*问/s)
  assert.equal(run('f1', 'find', broken), undefined, '第 4 次不重复说')
  // 好了一次再坏：重新数
  run('f1', 'find', '找到 2 处', false)
  assert.equal(run('f1', 'find', broken), undefined)
  assert.equal(run('f1', 'find', broken), undefined)
  assert.ok(run('f1', 'find', broken))
  // 别的工具各抛各的异常：不是同一个工具，不合着算
  assert.equal(run('f2', 'find', broken), undefined)
  assert.equal(run('f2', 'set_plan', broken), undefined)
  assert.equal(run('f2', 'get_status', broken), undefined)
})

test('面板工具连着失败：整批被 CLI 拒掉、连不上按服务数，一批只说一次；用户自己拒绝的不算', () => {
  const run = (id: string, tool: string, output: string, failed = true, refused = false) =>
    panelFaultHint(
      id,
      {
        kind: 'other',
        name: 'MCP',
        label: `panel · ${tool}`,
        detail: '',
        output,
        ...(failed && { failed }),
      } as ToolUse,
      () => refused,
    )
  const no = 'user rejected MCP tool call'
  assert.equal(run('g1', 'vcs_status', no), undefined)
  assert.equal(run('g1', 'knowledge_lookup', no), undefined)
  assert.deepEqual(run('g1', 'find', no)?.tools, ['vcs_status', 'knowledge_lookup', 'find'])
  // 同一批后面的、又各自试了几遍的都不再说
  for (const x of ['list_conversations', 'find', 'find', 'find']) assert.equal(run('g1', x, no), undefined)
  // 服务里有一个能用了，就不是整个服务坏
  run('g2', 'find', no)
  run('g2', 'find', no)
  run('g2', 'set_plan', '计划已更新', false)
  assert.equal(run('g2', 'vcs_status', no), undefined)
  // 用户在授权卡上点的拒绝，Codex 回的是同一句话
  for (let i = 0; i < 4; i++) assert.equal(run('g3', 'find', no, true, true), undefined)
})
