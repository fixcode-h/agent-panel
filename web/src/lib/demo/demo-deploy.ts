import { CLIS } from '@shared/clis'
import {
  composeAgentsMd,
  DeployConfig,
  DeployRun,
  deployTemplate,
  SKILL_TARGET,
  type DeployResult,
  type DeployState,
} from '@shared/deploy'
import { startDemoGlobalDocJob } from './demo-docs'

/**
 * 在线演示里的「部署」：没有本机目录，部署了什么记在页面内存里。
 * 和正式后端（server/deploy.ts）一样只管全局说明：技能不再部署（ADR 0100），skills 恒为空
 */
let config: DeployConfig = { agentsMd: deployTemplate(), skills: [], clis: ['claude', 'codex'], writeFiles: false }
const docs = new Map<string, string>()
const home = (p: string) => p.replace(/\$\{\w+:-([^}]*)\}/g, '$1').replace(/^~/, '/Users/demo')

function state(active: string[]): DeployState {
  const content = composeAgentsMd(config.agentsMd, [])
  return {
    config,
    template: deployTemplate(),
    skillRoot: home(SKILL_TARGET),
    skills: [],
    targets: CLIS.filter((d) => d.globalDoc && active.includes(d.id)).map((d) => {
      const cur = docs.get(d.id)
      return {
        cli: d.id,
        name: d.name,
        path: home(d.globalDoc!),
        status: cur === undefined ? 'missing' : cur === content ? 'same' : 'changed',
      }
    }),
  }
}

export function demoDeploy(method: string, sub: string | undefined, body: unknown, active: string[]): unknown {
  // 自带技能自动更新、部署不放技能：没有要提示更新的（和正式后端的 skillUpdates 一样永远是空的）
  if (sub === 'updates') return { shared: [], deployed: [] }
  if (sub === 'optimize') return startDemoGlobalDocJob(body as { content?: string; request?: string })
  if (sub === 'run') {
    const run = DeployRun.parse(body)
    config = DeployConfig.parse({ ...run, skills: [] })
    const out: DeployResult = { skills: [], kept: [], removed: [], docs: [] }
    const content = composeAgentsMd(run.agentsMd, [])
    // 和正式后端一样：没打开「也写进全局文件」时不写 CLI 的目录，以前写的清掉
    if (!run.writeFiles) {
      for (const [id] of docs)
        out.docs.push({ cli: id, path: home(CLIS.find((c) => c.id === id)!.globalDoc!), result: 'removed' })
      docs.clear()
      return { result: out, state: state(active) }
    }
    for (const d of CLIS.filter((x) => x.globalDoc && run.clis.includes(x.id) && active.includes(x.id))) {
      const cur = docs.get(d.id)
      docs.set(d.id, content)
      out.docs.push({
        cli: d.id,
        path: home(d.globalDoc!),
        result: cur === undefined ? 'created' : cur === content ? 'same' : 'updated',
      })
    }
    return { result: out, state: state(active) }
  }
  if (method === 'PUT') config = DeployConfig.parse({ ...(body as object), skills: [] })
  return state(active)
}
