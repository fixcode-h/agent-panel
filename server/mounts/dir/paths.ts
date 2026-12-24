/**
 * 挂载目录在哪（ADR 0113）：<数据目录>/mount/，一个 Agent 一个子目录。
 * 路径里不带版本号：Agent 的配置里写的就是这个地址，面板升级只换里面的内容
 */
import { MOUNT_FILES } from '../../../shared/external/files.ts'
import type { GuardEvent } from '../../../shared/external/hook.ts'
import { dataPath } from '../../store.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

/** 挂载目录（/ 分隔） */
export const mountRoot = () => slash(dataPath('mount'))
/** 一个 Agent 的那一份（/ 分隔） */
export const agentMountDir = (cli: string) => `${mountRoot()}/${cli}`
/** 给它读的约定 */
export const agentDocPath = (cli: string) => `${agentMountDir(cli)}/AGENTS.md`
/** 清理脚本：面板已经不在了也能用它把各 Agent 的配置清干净 */
export const unmountScriptPath = () => `${mountRoot()}/unmount.mjs`
/** 钩子程序：两家的自动保护启动的就是它（ADR 0115） */
export const hookScriptPath = () => `${mountRoot()}/${MOUNT_FILES.hook}`
/**
 * 写进 Agent 配置的钩子命令，几家一个写法。写 node，不像 MCP 条目那样写面板自己那个 node 的完整路径：
 * 命令一变 Codex 就要用户重新信任一次，面板换了 node 不该触发
 */
export const hookCommand = (cli: string, event: GuardEvent) =>
  `node "${hookScriptPath()}" --agent ${cli} --event ${event}`
