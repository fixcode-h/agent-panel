/**
 * 技能来源变了之后（启动、插件装删开关）要做的几件事（ADR 0100）：数据目录里的自带技能换成最新、
 * 装到 Agent 的没改过的副本跟上新版、清掉回收站里放了 30 天以上的。都在后台跑，失败只记日志
 */
import { syncBundled } from '../bundled-skills.ts'
import { log } from '../log.ts'
import { refreshAgentInstalls } from './agent-install.ts'
import { purgeTrash } from './trash.ts'

let running: Promise<void> = Promise.resolve() // 模块状态：运行时，几次触发排队跑，不并发写同一个目录

export function syncSkillsEverywhere() {
  running = running.then(async () => {
    try {
      await syncBundled()
      await refreshAgentInstalls()
      await purgeTrash()
    } catch (err) {
      log.warn('skills', `同步技能失败：${(err as Error).message}`)
    }
  })
  return running
}
