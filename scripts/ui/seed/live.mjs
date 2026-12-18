/**
 * 界面检查要的「正在等你」的场景：真服务端只认 Agent 真的发起过的请求（审批卡、阶段确认），
 * 往数据里塞一条是点不动的。这里让假 CLI 真的跑到那一步停下，返回等着的那个对话。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
 * parentAgentId 要是能启动工作流的角色。返回 { parent, kid }
 */
export async function childStageConfirm(api, { projectId, agentId, parentAgentId, nodeTitle, text }) {
  const wf = await confirmWorkflow(api, { agentId, nodeTitle, text, reports: [] })
  const panelLog = `${api.log}.plugin`
  // 父对话只能起项目设置里可选的工作流：先加进去
  const project = (await api.call('GET', '/projects')).find((x) => x.id === projectId)
  await api.call('PUT', `/projects/${projectId}`, { ...project, workflowIds: [...project.workflowIds, wf.id] })
  const scriptFile = path.join(api.tmp, `ui-start-${seq}.json`)
  writeFileSync(
    scriptFile,
    JSON.stringify([{ tool: 'start_workflow', args: { workflow: wf.name, input: `界面检查：${nodeTitle}` } }]),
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
