/**
 * 技能来源变了之后（启动、插件装删开关）要做的几件事：清掉以前留在别处的自带技能副本（数据目录 bundled-skills/、
 * 更早的 ~/.agents/skills/<名字>）、清一次旧版本放进 CLI 目录的东西（全局说明、钩子信任，ADR 0104）、把装到 Agent 的技能里下线的换成接替的、对一遍「安装到 Agent」的账、清掉回收站里放了 30 天以上的、重新生成挂载目录（server/mounts）。
 * 自带技能本身不用同步：原地读随包的那份（server/bundled-skills.ts）。都在后台跑，失败只记日志
 */
import { entries } from '../bundled-skills.ts'
import { log } from '../log.ts'
import { reconcileAgentInstalls } from './agent-install.ts'
import { cleanupOldStore } from './old-store.ts'
import { runOutsideCleanup } from '../cli/outside-cleanup.ts'
import { cleanFallbackMcpCopies, cleanLegacyApiProviders } from '../cli/legacy-cleanup.ts'
import { cleanupOldGlobalDocs } from '../deploy.ts'
import { replaceRetiredInstalls } from './retired-installs.ts'
import { moveFromLegacyRoot } from './store-move.ts'
import { purgeTrash } from './trash.ts'
import { checkMounts } from '../mounts/check.ts'
import { refreshMounts } from '../mounts/index.ts'

let running: Promise<void> = Promise.resolve() // 模块状态：运行时，几次触发排队跑，不并发写同一个目录

export function syncSkillsEverywhere() {
  running = running.then(async () => {
    try {
      const all = await entries()
      // 排在清旧副本前面：Codex 的安装目录就是 ~/.agents/skills，先清会把用户装的那份当成旧副本直接删掉，接替的也不装了
      await replaceRetiredInstalls()
      await moveFromLegacyRoot(all)
      await cleanupOldStore(all)
      await runOutsideCleanup({
        'global-doc-1': cleanupOldGlobalDocs,
        'api-provider-1': cleanLegacyApiProviders,
        'mcp-copy-1': cleanFallbackMcpCopies,
      })
      await reconcileAgentInstalls()
      await purgeTrash()
      // 挂载目录里的技能、约定随版本和插件变，跟着重新生成（ADR 0113）
      await refreshMounts()
      // 换完再查：被用户或别的工具弄坏的几处提醒一次
      await checkMounts()
    } catch (err) {
      log.warn('skills', `同步技能失败：${(err as Error).message}`)
    }
  })
  return running
}
