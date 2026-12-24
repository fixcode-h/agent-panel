import { shortVersion } from './cli-style'
import { type Agent, type CliStatus, type DirInfo, type Settings, type Workflow } from '@shared/schema'
import { agentRun, defaultSettings } from '@shared/settings'
import { runIssue } from './models/issue'
import { entryFlow, findRefCycle, flowLabel, getFlow, nodeSteps, reachable, refsOf, topoOrder } from '@shared/flow'
import { t } from '@shared/i18n'
import { agentTier, nodeMissingParams, paramLabel } from '@shared/agents/role'

export interface Check {
  ok: boolean
  label: string
  hint: string
  /** 可选项未满足时只提示，不算未就绪 */
  optional?: boolean
  /** 去设置的哪一页能解决 */
  goto?: string
}

export const isReady = (checks: Check[]) => checks.every((c) => c.ok || c.optional)

/** 判断「跑不跑得起来」要看的：各 Agent 的检测结果和设置（供应商、全局三档）；设置还没读到时按默认的算 */
export interface ReadyEnv {
  clis: CliStatus[]
  settings?: Settings | null
}

export function agentChecks(a: Agent, { clis, settings }: ReadyEnv): Check[] {
  const instr = a.instructions.trim()
  const s = settings ?? defaultSettings()
  const { cli } = agentRun(a, s)
  const issue = runIssue(a, s, clis)
  const st = clis.find((c) => c.id === cli)
  return [
    {
      // 看这个角色实际用谁跑：选了供应商、启用了三档的，默认 Agent 装没装、登没登录都不影响它
      ok: !issue,
      label: t('能跑起来'),
      hint: issue?.text ?? [st?.name ?? cli, shortVersion(st?.version)].filter(Boolean).join(' '),
      goto: issue && (issue.cli ? `cli:${issue.cli}` : 'models'),
    },
    { ok: a.enabled, label: t('已启用'), hint: a.enabled ? t('可以被工作流调用') : t('停用后工作流不会调用它') },
    {
      ok: !!a.model,
      label: t('已指定模型或档位'),
      hint: a.model.startsWith('@') ? t('按「模型」页的三档选模型') : a.model || t('留空会使用默认模型'),
      optional: true,
    },
    {
      ok: !!instr,
      label: t('已写角色设定'),
      hint: instr ? t('共 {n} 字', { n: instr.length }) : t('建议写清楚它的职责和交付标准'),
      optional: true,
    },
  ]
}

export function workflowChecks(w: Workflow, agents: Agent[], env: ReadyEnv, workflows: Workflow[] = []): Check[] {
  const byId = new Map(agents.map((a) => [a.id, a]))
  const main = byId.get(w.mainAgentId)
  const nodes = w.flows.flatMap((f) => f.nodes)
  // 子 Agent 在节点 / 步骤上选：用到的 Agent 就是主 Agent 加上这些
  const units = nodes.flatMap((n) => nodeSteps(n).map((s) => ({ n, s })))
  const used = [...new Set(units.filter(({ s }) => s.kind === 'agent' && s.agentId).map(({ s }) => s.agentId))]
  const team = [main, ...used.filter((id) => id !== w.mainAgentId).map((id) => byId.get(id))].filter(Boolean) as Agent[]
  const missing = [
    ...new Set(
      units
        .filter(({ s }) => s.kind === 'agent' && s.agentId && !byId.has(s.agentId))
        .map(({ n, s }) =>
          n.steps.length ? `${n.title || t('未命名节点')} · ${s.title || s.id}` : n.title || t('未命名节点'),
        ),
    ),
  ]
  // 节点只按档位执行（shared/agents/role.ts 的 nodeAgentRun）：用到的每一档都要跑得起来
  const s = env.settings ?? defaultSettings()
  const tiers = new Set(
    units
      .filter((u) => u.s.kind === 'agent')
      .map((u) => u.s.tier || agentTier(byId.get(u.s.agentId || w.mainAgentId) ?? { model: '' })),
  )
  const issue = [...tiers].map((tier) => runIssue({ cli: '', model: `@${tier}` }, s, env.clis)).find((x) => !!x)
  const notRunnable = team.filter((a) => !a.enabled)
  // 节点 / 步骤上必填（没有默认值）的参数还没填
  const lacking = units.flatMap(({ n, s }) => {
    if (s.kind !== 'agent') return []
    const miss = nodeMissingParams(byId.get(s.agentId || w.mainAgentId), s.params)
    const where = n.steps.length ? `${n.title || t('未命名节点')} · ${s.title || s.id}` : n.title || t('未命名节点')
    return miss.length ? [`${where}（${miss.map(paramLabel).join(t('、'))}）`] : []
  })
  const entry = entryFlow(w)
  const live = topoOrder(entry)
  const loose = w.flows.flatMap((f) => {
    const r = reachable(f)
    return f.nodes.filter((n) => !r.has(n.id)).map((n) => `${flowLabel(f, w)} · ${n.title || t('未命名节点')}`)
  })
  const emptyFlowNode = units.filter(({ s }) => s.kind === 'flow' && !s.flow).map(({ n }) => n.title || t('未命名节点'))
  const all = workflows.some((x) => x.id === w.id) ? workflows.map((x) => (x.id === w.id ? w : x)) : [w, ...workflows]
  const cycle = findRefCycle(w, all)
  const broken = w.flows.flatMap((f) =>
    refsOf(f)
      .filter((r) =>
        r.kind === 'sub' ? !getFlow(w, r.id) : workflows.length > 0 && !workflows.some((x) => x.id === r.id),
      )
      .map(() => flowLabel(f, w)),
  )
  const hooks = nodes.filter((n) => n.hooks.review || n.steps.some((s) => s.review)).length
  const subs = w.flows.length - 1

  return [
    {
      ok: !!main,
      // 不选也能跑：没指定角色的节点直接用默认 CLI，不带角色设定
      optional: true,
      label: t('已选择主角色'),
      hint: main ? main.name : t('没选时，没指定角色的节点直接用默认 Agent，不带角色设定'),
    },
    {
      ok: notRunnable.length === 0 && !issue,
      label: t('团队成员都可运行'),
      hint: issue
        ? issue.text
        : notRunnable.length
          ? t('{names} 已停用', { names: notRunnable.map((a) => a.name).join(t('、')) })
          : t('共 {n} 个角色', { n: team.length }),
    },
    {
      ok: lacking.length === 0,
      label: t('节点参数已填写'),
      hint: lacking.length
        ? t('这些节点还有必填参数没填：{names}', { names: lacking.slice(0, 3).join(t('、')) })
        : t('没有缺少的参数'),
    },
    {
      ok: live.length > 0 && emptyFlowNode.length === 0,
      label: t('已设计流程'),
      hint: !live.length
        ? t('从「开始」连一条线到{flow}的第一个节点', { flow: flowLabel(entry, w) })
        : emptyFlowNode.length
          ? t('这些流程节点还没选流程：{names}', { names: emptyFlowNode.join(t('、')) })
          : t('{n} 个节点', { n: live.length }) +
            (subs ? t('、{n} 个子流程', { n: subs }) : '') +
            (hooks ? t('，{n} 个节点带验收', { n: hooks }) : ''),
    },
    {
      ok: !cycle && broken.length === 0,
      label: t('流程引用正常'),
      hint: cycle
        ? t('流程循环调用：{cycle}', { cycle: cycle.join(' → ') })
        : broken.length
          ? t('{names} 引用的流程已经删除', { names: [...new Set(broken)].join(t('、')) })
          : t('没有循环调用'),
    },
    {
      ok: missing.length === 0,
      label: t('节点的角色都还在'),
      hint: missing.length
        ? t('这些节点的角色已经删除：{names}', { names: missing.join(t('、')) })
        : t('没指定角色的节点由主角色执行'),
    },
    {
      ok: loose.length === 0,
      label: t('节点都已连上'),
      hint: loose.length
        ? t('没有从开始连到、不会执行：{names}', { names: loose.slice(0, 4).join(t('、')) })
        : t('所有节点都会执行'),
      optional: true,
    },
    {
      ok: !!w.document.trim(),
      label: t('已写工作流说明'),
      hint: w.document.trim()
        ? t('共 {n} 字', { n: w.document.trim().length })
        : t('写清楚目标、规范和完成标准，每个节点都会看到'),
      optional: true,
    },
  ]
}

export function projectChecks(
  p: { path: string },
  /** undefined：还在检查 */
  dir: DirInfo | null | undefined,
  workflow: Workflow | undefined,
  agents: Agent[],
  env: ReadyEnv,
): Check[] {
  const dirOk = !!dir?.exists && dir.isDir
  const checking = dir === undefined && !!p.path.trim()
  return [
    {
      ok: dirOk || checking,
      label: t('本地目录可用'),
      hint: !p.path.trim()
        ? t('还没有选择目录')
        : checking
          ? t('正在检查…')
          : dirOk
            ? dir!.path
            : t('目录不存在或不是文件夹'),
    },
    {
      ok: !!dir?.gitBranch || checking,
      label: t('是 git 仓库'),
      hint: checking
        ? t('正在检查…')
        : dir?.gitBranch
          ? t('当前分支 {branch}', { branch: dir.gitBranch })
          : t('建议用 git 管理，方便查看和回退 Agent 的改动'),
      optional: true,
    },
    { ok: !!workflow, label: t('已指定工作流'), hint: workflow ? workflow.name : t('在项目或项目分类上指定') },
    {
      ok: !!workflow && isReady(workflowChecks(workflow, agents, env)),
      label: t('工作流已就绪'),
      hint: !workflow
        ? t('先指定工作流')
        : isReady(workflowChecks(workflow, agents, env))
          ? t('可以执行')
          : t('到工作流页面查看未通过的检查'),
    },
  ]
}
