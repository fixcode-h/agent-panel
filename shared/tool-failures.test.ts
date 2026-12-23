import assert from 'node:assert/strict'
import test from 'node:test'
import type { ToolUse } from './schema.ts'
import {
  NO_PROBES,
  addProbes,
  argErrorIn,
  panelFault,
  probeKind,
  probeTotal,
  toolFailures,
  toolsOutsideNodes,
  type ProbeFailures,
} from './tool-failures.ts'

const tool = (over: Partial<ToolUse> = {}): ToolUse => ({ kind: 'run', label: 'ls', detail: '', ...over })

test('探路失败：工具不存在、路径不存在、命令不存在分开认，退出码非零的业务失败不算', () => {
  // Pi 读一个不存在的文件：这是不熟目录，不是做错了事
  assert.equal(probeKind(tool({ failed: true, output: 'cat: missing.txt: No such file or directory' })), 'path')
  // 命令名写错
  assert.equal(probeKind(tool({ failed: true, output: 'bash: line 1: rgx: command not found' })), 'command')
  // Windows 上命令不存在
  assert.equal(
    probeKind(tool({ failed: true, output: "'npm.cmd' is not recognized as an internal or external command" })),
    'command',
  )
  // 工具名不存在：CLI 的工具表里没有它
  assert.equal(probeKind(tool({ failed: true, label: 'browser_open', output: 'Unknown tool: browser_open' })), 'tool')
  assert.equal(probeKind(tool({ failed: true, output: 'Tool not found: plan_update' })), 'tool')
  // 正常的执行失败（断言没过、权限、超时）不是探路
  assert.equal(probeKind(tool({ failed: true, exitCode: 1, output: 'failed: 断言没过' })), undefined)
  assert.equal(probeKind(tool({ failed: true, output: 'Permission denied' })), undefined)
  // 没标失败的不算，哪怕输出里带着这几个词
  assert.equal(probeKind(tool({ output: 'No such file or directory' })), undefined)
})

test('探路失败：分类表按原因从窄到宽匹配，工具名优先于命令行里的 No such file', () => {
  // 两个都能匹配时按更具体的那类算：Unknown tool 说的是工具，不是路径
  assert.equal(probeKind(tool({ failed: true, output: 'Unknown tool: read\nNo such file or directory' })), 'tool')
  // 127 只有命令不存在才有，路径不存在不会有
  assert.equal(probeKind(tool({ failed: true, exitCode: 127 })), 'command')
})

test('探路失败：编译、断言失败里带 does not exist 不算探路，Windows 的系统报错算路径', () => {
  // TS 的类型错误、Jest 的断言失败里都有 does not exist，它们不是探路（评审 R1）
  assert.equal(
    probeKind(
      tool({
        failed: true,
        exitCode: 1,
        output: "src/a.ts(3,7): error TS2339: Property 'foo' does not exist on type 'Bar'.",
      }),
    ),
    undefined,
  )
  assert.equal(probeKind(tool({ failed: true, output: 'Expected element does not exist' })), undefined)
  // 带 file / directory / path 的才是路径不存在
  assert.equal(probeKind(tool({ failed: true, output: 'Error: file does not exist: config.json' })), 'path')
  // Windows 的 cmd 说法以前漏计了
  assert.equal(probeKind(tool({ failed: true, output: 'The system cannot find the path specified.' })), 'path')
  assert.equal(probeKind(tool({ failed: true, output: '系统找不到指定的路径。' })), 'path')
})

test('工具调用合计：总数、失败数、探路分类一次遍历算出', () => {
  const stats = toolFailures([
    tool({}),
    tool({ failed: true, output: 'cat: a.txt: No such file or directory' }),
    tool({ failed: true, output: 'bash: line 1: nit: command not found' }),
    tool({ failed: true, output: 'Tool not found: spawn' }),
    tool({ failed: true, exitCode: 2, output: 'error TS2304' }),
  ])
  assert.equal(stats.calls, 5)
  assert.equal(stats.failed, 4)
  assert.deepEqual(stats.probeBy, { tool: 1, arg: 0, path: 1, command: 1 })
  // 探路失败是「失败的调用」里的一部分，不是另一类调用
  assert.equal(probeTotal(stats.probeBy), 3)
})

test('工具调用合计：没有工具调用时全是 0，相加只合并计数', () => {
  assert.deepEqual(toolFailures([]), { calls: 0, failed: 0, probeBy: NO_PROBES })
  assert.deepEqual(addProbes({ tool: 1, arg: 1, path: 0, command: 2 }, { tool: 0, arg: 0, path: 3, command: 0 }), {
    tool: 1,
    arg: 1,
    path: 3,
    command: 2,
  })
  // 旧记录里存的计数没有 arg：按 0 加，不出 NaN
  const old = { tool: 1, path: 0, command: 0 } as unknown as ProbeFailures
  assert.equal(addProbes(old, NO_PROBES).arg, 0)
  assert.equal(probeTotal(NO_PROBES), 0)
})

test('节点外的工具调用：任务级总数减各节点合计，负数按 0 算', () => {
  const all = toolFailures([
    tool({}),
    tool({ failed: true, output: 'cat: a.txt: No such file or directory' }),
    tool({ failed: true, output: 'bash: line 1: nit: command not found' }),
    tool({ failed: true, output: 'Tool not found: spawn' }),
  ])
  const node = { calls: 2, failed: 1, probeBy: { tool: 0, arg: 0, path: 1, command: 0 } }
  assert.deepEqual(toolsOutsideNodes(all, [node]), {
    calls: 2,
    failed: 2,
    probeBy: { tool: 1, arg: 0, path: 0, command: 1 },
  })
  // 节点合计比任务级还大时（手改过的数据）不能出现负数
  assert.deepEqual(toolsOutsideNodes(all, [all]), { calls: 0, failed: 0, probeBy: NO_PROBES })
  // 探路分类的差额比失败差额大时（手改过的数据）夹到失败数以内，不出现「失败 1 次、探路 2 次」
  const odd = toolsOutsideNodes({ calls: 3, failed: 1, probeBy: { tool: 1, arg: 0, path: 1, command: 0 } }, [
    { calls: 1, failed: 0, probeBy: NO_PROBES },
  ])
  assert.equal(odd.failed, 1)
  assert.equal(probeTotal(odd.probeBy), 1, '探路合计不能超过失败数')
})

test('参数传错：MCP 工具报未知参数、缺必填、zod 校验失败算探路的 arg，命令输出里的同样字样不算', () => {
  const mcp = (output: string) => tool({ kind: 'other', name: 'MCP', label: 'idea · lua_code', failed: true, output })
  // EmmyLua / UEToVS 按 ADR 0067 的错误码
  assert.equal(
    probeKind(mcp('{"error":"invalid_argument","message":"未知参数 projectPath，可用：action、query、project"}')),
    'arg',
  )
  assert.equal(probeKind(mcp('Unknown argument: projectPath')), 'arg')
  assert.equal(probeKind(mcp('MCP error -32602: Invalid arguments for tool search_symbols')), 'arg')
  assert.equal(probeKind(mcp('[{"code": "invalid_type", "expected": "string", "path": ["query"]}]')), 'arg')
  assert.equal(probeKind(mcp('missing required parameter: action')), 'arg')
  // 工具不存在照旧先认成 tool
  assert.equal(probeKind(mcp('Unknown tool: lua_codes')), 'tool')
  // 跑测试的输出里有 zod 的 invalid_type：那是断言失败，不是探路
  assert.equal(probeKind(tool({ failed: true, exitCode: 1, output: '"code": "invalid_type"' })), undefined)
  assert.equal(argErrorIn('Found 3 symbols'), '')
  assert.equal(argErrorIn("unexpected keyword argument 'scope'"), '多余参数')
})

test('面板故障：工具抛异常、连不上、超时、被 CLI 拒掉才算，业务上的失败和别家的工具不算', () => {
  const own = (output: string, over: Partial<ToolUse> = {}) =>
    panelFault(tool({ kind: 'other', name: 'MCP', label: 'panel · find', failed: true, output, ...over }))
  // 自己抛的：只说明这一个工具有问题
  assert.equal(own('面板出错，这一步没有做成：EACCES: permission denied, open /data/x.json')?.scope, 'tool')
  assert.equal(own('插件出错，这一步没有做成：Cannot read properties of undefined')?.scope, 'tool')
  assert.equal(own('工具 demo_run 超过 30 秒没有完成，已取消')?.scope, 'tool')
  // CLI 报的：说的是整个服务。前六条是真 CLI 连一个故意出错的 MCP 服务时的原话（2026-12-23 实测）
  for (const out of [
    'Error POSTing to endpoint: {"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"这一轮已经结束了"}}',
    'ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true`',
    'ECONNREFUSED: Unable to connect. Is the computer able to access the url?',
    'MCP server "panel" tool "find" timed out after 3s',
    'tool call error: tool call failed for `panel/find`\n\nCaused by:\n    timed out awaiting tools/call after 3s',
    'tool call error: tool call failed for `panel/find`\n\nCaused by:\n    0: Transport send error: Transport [x] error',
    'The operation timed out.',
    'MCP error -32001: Request timed out',
    '<tool_use_error>Error: MCP error -32000: Connection closed</tool_use_error>',
    'MCP server "panel" tool "find" sent no response or progress for 300s; aborting. If this server is configured…',
    'error sending request for url (http://127.0.0.1:8787/api/ask/mcp/x)',
    'Streamable HTTP error: Error POSTing to endpoint (HTTP 502)',
    'user rejected MCP tool call',
    "Claude requested permissions to use mcp__panel__find, but you haven't granted it yet.",
    '{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"这一轮已经结束了"}}',
  ])
    assert.equal(own(out)?.scope, 'server', out)

  // 参数写错、守卫退回、用户拒绝、编译测试没过、工具自己写明的原因：不是面板的问题
  for (const out of [
    '参数不对：action 写错了',
    '面板出错，这一步没有做成：[{"code":"invalid_type","path":["steps"]}]',
    'MCP error -32602: Invalid arguments for tool find',
    '【面板】这个对话是只读身份，不能改文件',
    '用户拒绝了这个操作\n不要用同样或等价的命令重试',
    '编译没通过：LINK : fatal error LNK1104，等链接器超时后退出（timed out）',
    '没有请求收尾：计划还有步骤没做完',
    '连不上编辑器：connect ECONNREFUSED 127.0.0.1:1',
    // 界面是英文时插件的说明整句没有中文；有的直接把连外部程序的原文交回来：都是用户那边的程序没开，不是面板连不上
    "Can't connect to the bridge of UE process 1234 (port 30010): connect ECONNREFUSED 127.0.0.1:30010",
    "Can't connect to the bridge of UE process 1234 (port 30010): fetch failed",
    'connect ECONNREFUSED 127.0.0.1:1666',
    'lark-cli timed out',
    'Screenshot timed out: the game window is minimized',
    'p4 opened：Perforce client error:\n\tConnect to server failed; check $P4PORT.\n\tconnect: 127.0.0.1:1666: Connection refused',
    '',
  ])
    assert.equal(own(out), undefined, out)
  // 没标失败的、别家 MCP 服务的、CLI 自己的命令：不归这里管
  assert.equal(own('The operation timed out.', { failed: undefined }), undefined)
  assert.equal(own('The operation timed out.', { label: 'notion · search' }), undefined)
  assert.equal(own('The operation timed out.', { kind: 'run', name: undefined, label: 'curl panel/find' }), undefined)
  // 经 more_tools 调的按真正的那个工具算；转给别家服务的不算面板的
  const more = (name: string) => ({
    label: 'panel · more_tools',
    input: JSON.stringify({ name, arguments: {} }),
  })
  assert.equal(own('The operation timed out.', more('list_peers'))?.tool, 'list_peers')
  assert.equal(own('The operation timed out.', more('notion__search')), undefined)
})
