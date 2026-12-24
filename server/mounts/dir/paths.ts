/**
 * 挂载目录在哪（ADR 0113）：<数据目录>/mount/，一个 Agent 一个子目录。
 * 路径里不带版本号：Agent 的配置里写的就是这个地址，面板升级只换里面的内容
 */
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
