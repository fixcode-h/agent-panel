/**
 * 契约探查：按 catalog / tasks 契约把接口走一遍，逐个用 contractProblems 查返回形状。
 * 在 scripts/e2e/17-contracts.mjs 里对着真服务端跑：少了字段、多了一层包装，报错里直接写出是哪个接口。
 *
 * 只给测试用，正式代码不要引入。会建一个分类、一个标签、一个角色副本，走完都删掉；
 * 建一个全局的自建工具再删掉；技能改一下再恢复默认；给第一个项目记一条教训，删一个对话再从回收站恢复；建一个风格再删掉；工作总结的项目配置原样存回去。
 * 数据和清理只读占用、内存、清理清单，导出一份配置（不清、不导入）；Chat 记忆记一条再删掉、「关于我」原样存回去；
 * 页面外会话的提问只读列表、把一个探查用会话的开关设成关。
 * 钩子只读列表、最近触发和校验，不建钩子（建了会在真机的对话里触发）。工具网关只读记录和能力表，模式原样存回去；外部服务代理的开关原样存回去。
 */
import { catalogContract as C } from './catalog.ts'
import { dataContract as D } from './data.ts'
import { chatMemoryContract as CM } from './chat-memory.ts'
import { asksContract as AK } from './asks.ts'
import { accountsContract as AC } from './accounts.ts'
import { appContract as APP } from './app.ts'
import { taskActionsContract as A2 } from './task-actions.ts'
import { taskViewsContract as V } from './task-views.ts'
import { taskIoContract as IO } from './task-io.ts'
import { integrationsContract as IG } from './integrations.ts'
import { fsContract as FS, uploadsContract as UP } from './local-files.ts'
import { clisContract as CL } from './clis.ts'
import { projectFilesContract as PF } from './project-files.ts'
import { usageContract as US } from './usage.ts'
import { awayContract as AW } from './away.ts'
import { pluginsContract as PL } from './plugins.ts'
import { cliExtrasContract as CX } from './cli-extras.ts'
import { libraryContract as LB, projectSkillsContract as PS } from './library.ts'
import { mcpToolsContract as MCT, projectMcpContract as PM } from './mcp-library.ts'
import { contractProblems, urlOf, type Endpoint, type Query } from './define.ts'
import type { Settings } from '../settings-schema.ts'
import { projectsContract as P } from './projects.ts'
import { tasksContract as T } from './tasks.ts'
import { trashContract as R } from './trash.ts'
import { mcpCatalogContract as M } from './mcp-catalog.ts'
import { hooksContract as H } from './hooks.ts'
import { browserExtContract as B, stylesContract as S } from './styles.ts'
import { lessonDraftsContract as L, summaryContract as W } from './summary.ts'
import { customToolsContract as K } from './custom-tools.ts'
import { agentToolsContract as A } from './agent-tools.ts'
import { toolGatewayContract as TG } from './tool-gateway.ts'
import { mcpProxyContract as MP } from './mcp-proxy.ts'
import { knowledgeContract as KN } from './knowledge.ts'
import { knowledgeHistoryContract as KH } from './knowledge-history.ts'
import { commandRulesContract as CR } from './command-rules.ts'
import { mountsContract as MT } from './mounts.ts'
import { sharedDocContract as SD } from './shared-doc.ts'
import { toolsContract as TL } from './tools.ts'
import { taskPushContract as TP } from './task-push.ts'

/** 发一个请求、拿回解析好的 JSON（204 时是 undefined）；失败直接抛 */
export type ProbeFetch = (method: string, url: string, body?: unknown) => Promise<unknown>

export interface ProbeReport {
  /** 走过的接口（方法 + 契约路径） */
  checked: string[]
  /** 对不上的：「GET /agents：缺字段 [0].xxx」 */
  problems: string[]
}

type Hit = <E extends Endpoint>(
  ep: E,
  opts?: { params?: Record<string, string>; query?: Query; body?: unknown },
) => Promise<never>
type ProbeProject = Record<string, unknown> & { id: string; updatedAt: string }

/** 项目设置：原样存回去（带读取时的版本）、记一条教训、问是不是面板源码；知识页只读的那几个 */
async function probeProject(hit: Hit, p: ProbeProject) {
  await hit(P.update, { params: { id: p.id }, body: { ...p, expectedUpdatedAt: p.updatedAt } })
  await hit(P.addLesson, { params: { id: p.id }, body: { title: '契约探查的教训' } })
  await hit(P.panelSource, { params: { id: p.id } })
  await hit(P.capabilityProbe, { body: { projectId: p.id, path: String(p.path ?? '') } })
  // 知识页「去处」：只读分组（写技能、AGENTS.md 会改项目文件，不在探查里做）
  await hit(KN.destinations, { params: { id: p.id } })
  // 「从以前的对话里找」：开始找要调模型，不在探查里做
  await hit(KH.view, { params: { id: p.id } })
}

export async function probeContracts(send: ProbeFetch): Promise<ProbeReport> {
  const checked: string[] = []
  const problems: string[] = []
  const hit: Hit = async (ep, opts = {}) => {
    const name = `${ep.method} ${ep.path}`
    const res = await send(ep.method, urlOf(ep.path, opts.params, opts.query), opts.body)
    if (!checked.includes(name)) checked.push(name)
    for (const p of contractProblems(ep.res, res)) problems.push(`${name}：${p}`)
    return res as never
  }

  // 设置：读一份，拿其中两项原样存回去
  const { stepTimeoutMinutes, appearance } = (await hit(C.settings)) as Settings
  await hit(C.patchSettings, { body: { stepTimeoutMinutes, appearance } })

  // 分类、标签：建一个、改一下、删掉
  const cat = (await hit(C.createCategory, { body: { name: '契约探查分类', scope: 'agent' } })) as { id: string }
  await hit(C.renameCategory, { params: { id: cat.id }, body: { name: '契约探查分类2' } })
  await hit(C.categories)
  await hit(C.deleteCategory, { params: { id: cat.id } })

  const tag = (await hit(C.createTag, { body: { name: '契约探查标签', color: 'blue' } })) as { id: string }
  await hit(C.updateTag, { params: { id: tag.id }, body: { name: '契约探查标签2', color: 'teal' } })
  await hit(C.tags)
  await hit(C.deleteTag, { params: { id: tag.id } })

  // 角色：拿第一个复制一份（复制出来的是普通角色），改个名，再删掉
  const agents = (await hit(C.agents)) as { id: string; name: string; origin?: string }[]
  if (agents[0]) {
    const copy = (await hit(C.createAgent, {
      body: { ...agents[0], id: undefined, name: '契约探查角色', origin: '' },
    })) as Record<string, unknown> & { id: string }
    await hit(C.updateAgent, { params: { id: copy.id }, body: { ...copy, name: '契约探查角色2' } })
    await hit(C.deleteAgent, { params: { id: copy.id } })
    // 删掉的角色进了回收站：恢复出来，再删掉并彻底清掉
    const items = (await hit(R.items)) as { kind: string; id: string }[]
    if (items.some((x) => x.kind === 'agent' && x.id === copy.id)) {
      await hit(R.restoreItem, { params: { kind: 'agent', id: copy.id }, body: {} })
      await hit(C.deleteAgent, { params: { id: copy.id } })
      await hit(R.purgeItem, { params: { kind: 'agent', id: copy.id } })
    }
  }

  await hit(C.workflows)
  await hit(C.projectCategories)
  await hit(C.schedules)
  const projects = (await hit(C.projects)) as ProbeProject[]

  if (projects[0]) await probeProject(hit, projects[0])
  // 全局教训原样存回去
  const lessons = await hit(P.globalLessons)
  await hit(P.saveGlobalLessons, { body: { lessons, confirmed: true } })

  // 任务：每个项目的列表；找一个有子对话的父对话测详情和子对话栏
  let parent = ''
  for (const p of projects) {
    const list = (await hit(T.list, { query: { projectId: p.id } })) as { id: string; childrenWorking?: number }[]
    for (const t of list) {
      if (parent) break
      const kids = (await hit(T.children, { params: { id: t.id } })) as unknown[]
      if (kids.length) parent = t.id
    }
  }
  if (parent) await hit(T.page, { params: { id: parent }, query: { limit: 40 } })
  // 撤销一条不存在的放行规则：什么都不改，只看返回形状
  if (parent) await hit(T.revokeRule, { params: { id: parent }, body: { revokeRule: 'contract:probe' } })
  // 实时推送的登记和撤销：连接 id 是编的，两个都回 ok: false，不会真的开始推
  await hit(TP.open, { body: { conn: 'contract-probe', sub: 'a', task: parent || 'none', rev: '' } })
  await hit(TP.close, { body: { conn: 'contract-probe', sub: 'a' } })

  // 回收站：删一个顶层对话、列出来、再恢复
  const first = projects[0]
    ? ((await send('GET', urlOf(T.list.path, {}, { projectId: projects[0].id }))) as { id: string }[])[0]
    : undefined
  if (first) {
    await hit(R.deleteTask, { params: { id: first.id } })
    await hit(R.tasks)
    await hit(R.restoreTask, { params: { id: first.id }, body: {} })
  }

  // 对一条对话做操作：只挑改完能原样改回来的——置顶再取消（完整和摘要两种返回）、标记已读、名下的工作流运行、
  // 页面还开着的心跳（204 无内容）。停止、继续、分叉这些会动 CLI 进程，不在这里碰
  if (first) {
    const id = { id: first.id }
    await hit(A2.patch, { params: id, body: { pinned: true } })
    await hit(A2.patch, { params: id, query: { summary: 1 }, body: { pinned: false } })
    await hit(A2.markSeen, { params: id, body: {} })
    await hit(A2.presence, { params: id, body: { viewerId: 'contract-probe', active: false } })
    await hit(T.list, { query: { owner: first.id } })
  }

  // 读一条对话各方面的情况（都是只读的）和几张跨对话的清单
  await hit(V.bugs)
  await hit(V.flow)
  await hit(V.disk)
  await hit(V.keepAlive)
  await hit(V.staleProcesses)
  if (first) {
    const id = { id: first.id }
    await hit(V.lite, { params: id, query: { lite: 1 } })
    await hit(V.runUsage, { params: id })
    await hit(V.childrenStats, { params: id })
    await hit(V.processes, { params: id })
    await hit(V.memory, { params: id })
    await hit(V.collab, { params: id })
    await hit(V.lifecycle, { params: id })
    await hit(V.session, { params: id, query: { cli: 'claude' } })
    await hit(V.files, { params: id })
    await hit(V.fileLevel, { params: id, query: { path: '' } })
    await hit(V.searchNames, { params: id, query: { mode: 'name', q: 'contract-probe' } })
    await hit(V.searchContent, { params: id, query: { mode: 'content', q: 'contract-probe' } })
    await hit(V.sharedDir, { params: id })
    await hit(V.worktrees, { params: id })
    await hit(V.patchStatus, { params: id })
    await hit(V.logWatchStatus, { params: id })
    await hit(IO.export, { params: id })
    await hit(IO.cleanupPreview, { params: id })
  }

  // 本机目录、附件和外部 CLI 授权（只读的几项；path 为空列出快速入口）
  const listing = (await hit(FS.list)) as { path?: string } | undefined
  if (listing?.path) {
    await hit(FS.inspect, { query: { path: listing.path } })
    await hit(FS.vcs, { query: { path: listing.path } })
  }
  await hit(UP.resolve, { body: { paths: [] } })
  const tools = (await hit(IG.list)) as { id: string }[] | undefined
  if (tools?.[0]) {
    await hit(IG.loginStatus, { params: { id: tools[0].id } })
    await hit(IG.installStatus, { params: { id: tools[0].id } })
  }

  // 各个 CLI、Skills 库、MCP 库（只读的几项；查新版本要联网，不探。模型目录的契约带着整份目录数据，
  // 这个文件要能被 node 直接跑，不引它）
  await hit(CL.shells)
  await hit(CL.jobs)
  await hit(CL.specs)
  const clis = (await hit(CL.list)) as { id: string }[] | undefined
  if (clis?.[0]) {
    const params = { id: clis[0].id }
    await hit(CL.models, { params })
    await hit(CL.limits, { params })
    await hit(CL.commands, { params })
    await hit(CL.skills, { params })
    await hit(CX.config, { params })
  }
  // 扩展包（packages）只有定义里写了的 CLI 有，别的会回 400，这里不探
  await hit(LB.list, { query: { kind: 'skill' } })
  await hit(LB.list, { query: { kind: 'command' } })
  const bundled = (await hit(LB.bundled)) as { items: { name: string }[] } | undefined
  if (bundled?.items[0]) await hit(LB.bundledEntry, { query: { name: bundled.items[0].name } })
  await hit(MCT.list)
  await hit(AW.get)
  // 插件：列表和市场缓存（cached=1 没缓存也不去 GitHub 读）
  await hit(PL.list)
  await hit(PL.market, { query: { cached: 1 } })
  await hit(US.report, { query: { grain: 'day', count: 7 } })
  await hit(US.spend)
  await hit(V.search, { query: { q: 'contract-probe' } })
  if (projects[0]) {
    // 项目文件浏览：根信息、列一层、按名字搜
    const params = { projectId: projects[0].id }
    await hit(CX.projectTrust, { params })
    await hit(PF.mention, { params, query: { q: 'a' } })
    await hit(PF.tree, { params })
    await hit(PF.level, { params, query: { path: '' } })
    await hit(PF.searchNames, { params, query: { mode: 'name', q: 'contract-probe' } })
    await hit(PS.list, { query: { projectId: projects[0].id } })
    await hit(PM.list, { query: { projectId: projects[0].id } })
  }

  // 设置 →「MCP」：能力目录、自检（只读）
  await hit(M.catalog)
  await hit(M.check, { body: { projectId: '', agentId: '', cli: 'claude', kind: 'parent' } })

  // 设置 →「钩子」：列表（全局、按项目）、最近触发、只查形状的校验
  await hit(H.list)
  if (projects[0]) await hit(H.list, { query: { projectId: projects[0].id } })
  // 命令在哪跑的规则：读列表、固定一条、删掉
  if (projects[0]) {
    const params = { id: projects[0].id }
    await hit(CR.list, { params })
    await hit(CR.pin, { params, body: { key: 'make contract-probe', pin: 'panel' } })
    await hit(CR.forget, { params, body: { key: 'make contract-probe' } })
  }
  await hit(H.triggers)
  // 工具网关：列记录、统计、能力表（不带项目，不去问本机的外部服务），模式原样存回去
  await hit(TG.calls, { query: { limit: 5 } })
  await hit(TG.stats, { query: { n: 50 } })
  await hit(TG.capabilities)
  const gw = (await hit(TG.settings)) as { enabled: boolean }
  await hit(TG.setSettings, { body: { enabled: gw.enabled } })
  // 外部服务代理：给 Agent 的工具（不带项目），开关原样存回去
  const px = (await hit(MP.exposure)) as { enabled: boolean }
  await hit(MP.setSettings, { body: { enabled: px.enabled } })
  await hit(H.check, { body: { def: { name: '契约探查', event: 'task.done', action: { type: 'http', url: '' } } } })

  // 风格库：建一个、改个名、删掉；浏览器扩展只读连接状态（装、刷新会打开浏览器和文件夹）
  await hit(S.list)
  const style = (await hit(S.create, { body: { name: '契约探查风格' } })) as { id: string }
  await hit(S.update, { params: { id: style.id }, body: { name: '契约探查风格2' } })
  await hit(S.remove, { params: { id: style.id } })
  await hit(B.status)

  // 工作总结：报告列表、项目配置原样存回去、候选教训草稿（提炼会跑 CLI，不探）
  await hit(W.list)
  const summaryConfig = await hit(W.config)
  await hit(W.saveConfig, { body: summaryConfig })
  await hit(L.list)

  // 自建工具：建一个全局的、只展开命令试一下、再删掉（不真的执行）
  await hit(K.list)
  const draft = {
    id: 'contract-probe',
    name: '契约探查工具',
    run: { command: 'echo {{word}}' },
    params: [{ name: 'word' }],
  }
  await hit(K.save, { body: { scope: 'global', tool: draft, replace: true, note: '', by: '' } })
  await hit(K.run, { body: { scope: 'global', id: 'contract-probe', args: { word: 'hi' }, dryRun: true } })
  await hit(K.remove, { params: { scope: 'global', id: 'contract-probe' } })

  // Agent 工具 → 技能：读列表，改一个技能再恢复默认，看最近推送，上限原样存回去
  const skills = (await hit(A.skills)) as { skills: { name: string }[]; limit: number }
  const one = skills.skills[0]?.name
  if (one) {
    await hit(A.updateSkill, { params: { name: one }, body: { always: true } })
    await hit(A.updateSkill, { params: { name: one }, body: { reset: true } })
    await hit(A.skillPushes, { params: { name: one } })
  }
  await hit(A.setSkillLimit, { body: { tokens: skills.limit } })

  // 挂载到 Agent：只读状态，把勾选原样存一次（没挂着就只写面板自己的文件；挂载、卸下会写 Agent 的配置，不探）；
  // 通用约定读一份，空着存一次（不带 body 就是不改）
  const mounts = (await hit(MT.state)) as { items: { id: string; category: string }[]; agents: { cli: string }[] }
  const agent = mounts.agents[0]?.cli
  if (agent) await hit(MT.picks, { body: { cli: agent, set: {} } })
  const item = mounts.items[0]
  if (item) await hit(MT.category, { body: { id: item.id, category: null } })
  // 「外面能做什么」和开机自动启动只读：改它们的两个接口只收面板页面发来的
  await hit(MT.perms)
  await hit(MT.autostart)
  // 一起用的工具、项目 AGENTS.md 里的指路只读：写的那两个会改 Agent 的配置和项目里的文件
  await hit(MT.companions)
  if (projects[0]?.path) await hit(MT.projectGuide, { query: { projectId: projects[0].id } })
  await hit(SD.state)
  await hit(SD.save, { body: {} })

  // 数据和清理：只读的几个，加一次只导出配置（清理和导入会动数据，不探）
  await hit(D.usage)
  await hit(D.memory)
  await hit(D.cleanup)
  await hit(D.imports)
  await hit(D.version)
  await hit(D.worktrees)
  await hit(D.export, { query: { kinds: 'config' } })

  // Chat 记忆：记一条再删掉，「关于我」原样存回去
  const mem = (await hit(CM.view)) as { about: string; items: { id: string; text: string }[] }
  await hit(CM.saveAbout, { body: { about: mem.about } })
  const added = (await hit(CM.add, { body: { text: '契约探查：记一条长期偏好' } })) as typeof mem
  const mine = added.items.find((x) => x.text.includes('契约探查'))
  if (mine) await hit(CM.forget, { params: { id: mine.id } })

  // 页面外会话的提问：一个没人用的会话，列表是空的，开关设成关
  await hit(AK.list, { query: { scope: 'contract-probe' } })
  await hit(AK.flag, { body: { scope: 'contract-probe', askUser: false } })

  // 账号和 API：只读的几项（登录、切换会动本机 CLI 的凭据，不在这里碰）；没在登录的 CLI 登录状态是 null
  await hit(AC.list)
  await hit(AC.detectedApis)
  await hit(AC.lostKeys)
  await hit(AC.loginStatus, { params: { cli: 'contract-probe' } })

  // 版本和更新：发布列表只读上次存下的（cached），不联网；没有在跑的更新时是 null
  await hit(APP.version)
  await hit(APP.releases, { query: { cached: 1 } })
  await hit(APP.installCurrent)
  await hit(APP.rollbackInfo)
  await hit(APP.interrupted)
  await hit(APP.restartInterrupted)

  // 小工具「程序走代理」：只读概览和本机程序列表（装组件、改名单会动这台电脑的网络，不在这里碰）
  await hit(TL.appProxy)
  await hit(TL.appProxyApps)

  return { checked, problems }
}
