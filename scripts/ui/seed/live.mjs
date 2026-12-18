/**
 * 界面检查要的「正在等你」的场景：真服务端只认 Agent 真的发起过的请求（审批卡、阶段确认），
 * 往数据里塞一条是点不动的。这里让假 CLI 真的跑到那一步停下，返回等着的那个对话。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'

let seq = 0

/**
 * 一个勾了「完成后等我确认」的工作流节点跑完、停在阶段确认上。
 * text 是节点的结果（审阅弹窗里按 Markdown 渲染的那段）；reports 给了就让它先交阶段报告（submit_report 的参数，一版一份）。
 * 返回停在确认上的工作流对话
 */
async function confirmWorkflow(api, { agentId, nodeTitle, text, reports }) {
  const n = ++seq
  const replyFile = path.join(api.tmp, `ui-stage-${n}.md`)
  writeFileSync(replyFile, text)
  let instructions = `REPLY_FILE(${replyFile})`
  if (reports.length) {
    const scriptFile = path.join(api.tmp, `ui-stage-${n}.json`)
    writeFileSync(scriptFile, JSON.stringify(reports.map((args) => ({ tool: 'submit_report', args }))))
    instructions += ` PANEL_SCRIPT(${scriptFile})`
  }
  return api.call('POST', '/workflows', {
    name: `界面检查-阶段确认-${n}`,
    description: '',
    mainAgentId: agentId,
    members: [],
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [{ id: 'n1', title: nodeTitle, agentId: '', instructions, x: 0, y: 0, hooks: { confirm: true } }],
        edges: [
          { id: 'e1', from: 'start', to: 'n1' },
          { id: 'e2', from: 'n1', to: 'end' },
        ],
      },
    ],
    entryFlowId: 'main',
    document: '',
  })
}

const confirmOf = (api, id) =>
  api.call('GET', `/tasks/${id}`).then((t) => (t.requests.some((r) => r.kind === 'confirm') ? t : null))

export async function stageConfirm(api, { projectId, agentId, nodeTitle, text, reports = [] }) {
  const wf = await confirmWorkflow(api, { agentId, nodeTitle, text, reports })
  const task = await api.call('POST', '/tasks', {
    projectId,
    mode: 'workflow',
    workflowId: wf.id,
    prompt: `界面检查：${nodeTitle}`,
  })
  return api.waitFor(() => confirmOf(api, task.id), { label: `「${nodeTitle}」的阶段确认`, timeout: 60000 })
}

/**
 * 同上，但工作流是一个父对话起的（start_workflow），停在确认上的是它名下的工作流运行。
 * parentAgentId 要是能启动工作流的角色；reports 同 stageConfirm，title 是这次运行的短标题。返回 { parent, kid }
 */
export async function childStageConfirm(
  api,
  { projectId, agentId, parentAgentId, nodeTitle, text, reports = [], title },
) {
  const wf = await confirmWorkflow(api, { agentId, nodeTitle, text, reports })
  const panelLog = `${api.log}.plugin`
  // 父对话只能起项目设置里可选的工作流：先加进去
  const project = (await api.call('GET', '/projects')).find((x) => x.id === projectId)
  await api.call('PUT', `/projects/${projectId}`, { ...project, workflowIds: [...project.workflowIds, wf.id] })
  const scriptFile = path.join(api.tmp, `ui-start-${seq}.json`)
  writeFileSync(
    scriptFile,
    JSON.stringify([
      {
        tool: 'start_workflow',
        args: { workflow: wf.name, input: `界面检查：${nodeTitle}`, ...(title ? { title } : {}) },
      },
    ]),
  )
  const parent = await api.call('POST', '/tasks', {
    projectId,
    mode: 'agent',
    agentId: parentAgentId,
    prompt: `用工作流「${wf.name}」做这件事 PANEL_SCRIPT(${scriptFile})`,
  })
  // 启动工作流的授权卡替用户点「允许」（这张卡本身在 02d 的别处测）
  let granted = false
  const kid = await api.waitFor(
    async () => {
      const ask = granted
        ? null
        : (await api.call('GET', `/tasks/${parent.id}`)).requests.find((r) => r.rule === 'workflow:start')
      if (ask) {
        granted = true
        await api.call('POST', `/tasks/${parent.id}/requests/${ask.id}`, { allow: true })
      }
      // 运行不是子对话（挂在 flowRun.owner 上）：它的 id 从假 CLI 记下的 start_workflow 返回里取
      const id = existsSync(panelLog)
        ? readFileSync(panelLog, 'utf8').match(new RegExp(`${wf.name}[^\\n]*（id: ([\\w-]+)）`))?.[1]
        : ''
      if (id) return confirmOf(api, id)
      return null
    },
    { label: `子对话「${nodeTitle}」的阶段确认`, timeout: 60000 },
  )
  return { parent, kid }
}

/**
 * 把还在跑、还在等确认的对话都停掉。有对话在跑时服务端不让导入数据，
 * 所以一个真跑起来的场景看完、后面还要改预置数据时先调它
 */
export async function stopAll(api) {
  for (const t of await api.call('GET', '/tasks?all=1'))
    if (t.status === 'running') await api.call('POST', `/tasks/${t.id}/stop`).catch(() => {})
}

/**
 * 一个对话里真的挂着几条还在跑的后台命令（run_background）。jobs 是 [{ name, command }]，命令要自己能跑很久。
 * 返回这个对话
 */
export async function backgroundJobs(api, { projectId, agentId, jobs }) {
  const scriptFile = path.join(api.tmp, `ui-jobs-${++seq}.json`)
  writeFileSync(scriptFile, JSON.stringify(jobs.map((args) => ({ tool: 'run_background', args }))))
  const task = await api.call('POST', '/tasks', {
    projectId,
    mode: 'chat',
    agentId,
    prompt: `把这几条放到后台跑 PANEL_SCRIPT(${scriptFile})`,
  })
  return api.waitFor(
    async () => {
      const t = await api.call('GET', `/tasks/${task.id}`)
      return (t.live?.jobs?.length ?? 0) >= jobs.length ? t : null
    },
    { label: '后台命令跑起来', timeout: 60000 },
  )
}

/**
 * 让一个对话真的过一遍工具网关：假 CLI 按清单逐个跑工具前钩子（GATE_FILE），调用记录、技能推送、改完自动校验、
 * 改道都是面板自己算出来的。calls: [{ tool, input, show?, result? }]，show 的在对话里有工具卡片。
 * mode 给了就先把这个项目的网关设成它，跑完恢复成跟随全局。返回跑完的对话
 */
export async function gatewayCalls(api, { projectId, agentId, title, calls, mode }) {
  const file = path.join(api.tmp, `ui-gate-${++seq}.json`)
  writeFileSync(file, JSON.stringify(calls.map((c) => ({ gate: 'ui', ...c }))))
  const setMode = (m) => api.call('PUT', '/tool-gateway/settings', { project: { id: projectId, mode: m } })
  if (mode) await setMode(mode)
  const task = await api.call('POST', '/tasks', {
    projectId,
    mode: 'agent',
    agentId,
    prompt: `${title} GATE_FILE(${file})`,
  })
  const done = await api.waitFor(
    async () => {
      const t = await api.call('GET', `/tasks/${task.id}`)
      return t.status === 'running' ? null : t
    },
    { label: `「${title}」过完网关`, timeout: 60000 },
  )
  if (mode) await setMode(null)
  return done
}

/**
 * 起一个真的外部 MCP 服务（HTTP，只在本机）：`/mcp` 答 initialize、tools/list、tools/call，`/old` 一律 405
 * （面板的客户端不支持的旧协议长这样）。返回 { url, oldUrl, close }
 */
export async function fakeMcpServer(tools) {
  const server = createServer((req, res) => {
    if (!req.url.startsWith('/mcp')) return void res.writeHead(405).end()
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const msg = body ? JSON.parse(body) : {}
      if (req.method !== 'POST' || msg.id === undefined) return void res.writeHead(202).end()
      const result =
        msg.method === 'initialize'
          ? {
              protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'ui-fake', version: '1' },
            }
          : msg.method === 'tools/list'
            ? { tools: tools.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) }
            : msg.method === 'tools/call'
              ? { content: [{ type: 'text', text: `${msg.params?.name} 的结果` }] }
              : {}
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const at = `http://127.0.0.1:${server.address().port}`
  return { url: `${at}/mcp`, oldUrl: `${at}/old`, close: () => server.close() }
}
