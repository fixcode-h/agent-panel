import { CLIS } from '@shared/clis'
import {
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
let config: DeployConfig = { agentsMd: deployTemplate(), skills: [], clis: ['claude', 'codex'] }
const home = (p: string) => p.replace(/\$\{\w+:-([^}]*)\}/g, '$1').replace(/^~/, '/Users/demo')

function state(active: string[]): DeployState {
  return {
    config,
    template: deployTemplate(),
    skillRoot: home(SKILL_TARGET),
    skills: [],
    targets: CLIS.filter((d) => d.globalDoc && active.includes(d.id)).map((d) => ({ cli: d.id, name: d.name })),
  }
}

export function demoDeploy(method: string, sub: string | undefined, body: unknown, active: string[]): unknown {
  // 自带技能自动更新、部署不放技能：没有要提示更新的（和正式后端的 skillUpdates 一样永远是空的）
  if (sub === 'updates') return { shared: [], deployed: [] }
  if (sub === 'optimize') return startDemoGlobalDocJob(body as { content?: string; request?: string })
  if (sub === 'run') {
    const run = DeployRun.parse(body)
    config = DeployConfig.parse({ ...run, skills: [] })
    // 和正式后端一样：只保存，启动时带上；演示里没有以前写进 CLI 目录的文件要清
    const out: DeployResult = { skills: [], kept: [], removed: [], docs: [] }
    return { result: out, state: state(active) }
  }
  if (method === 'PUT') config = DeployConfig.parse({ ...(body as object), skills: [] })
  return state(active)
}
