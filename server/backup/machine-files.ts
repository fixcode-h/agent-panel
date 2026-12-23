/**
 * 「面板在这台电脑上动过哪些面板外的东西」的账本：整份换数据（导入备份、还原、退回旧版本）时沿用本机现在的。
 * 它们记的是 Agent 目录、CLI 配置文件里现在的样子，那些东西不在数据目录里、不会跟着换：
 * 账本换成别的电脑或以前的，已经装出去的技能、挂载、写进 CLI 配置的 MCP 就认不出是面板放的，更新和卸载都做不了
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import type { SwapWhy } from '../../shared/data.ts'

export const MACHINE_FILES = [
  'config/agent-installs.json', // 技能装到了哪些 Agent（server/skills/agent-install.ts）
  'config/agent-mounts.json', // 挂载到 Agent 的标记块（server/mounts/index.ts）
  'config/outside-writes.json', // 面板外写过哪些文件（server/cli/outside.ts）
  'config/plugin-mcp-fallback.json', // 插件写进 CLI 全局配置的 MCP（server/plugins/declared-sync.ts）
  'config/deploy-docs.json', // 以前部署写的全局说明的哈希（server/deploy.ts）
  'config/bundled-skills-installed.json', // 以前装进 Agent 目录的自带技能的指纹（server/skills/installed-record.ts）
]

/**
 * 旧版本放在面板外的东西清到哪一步了，只在程序不换时沿用。退回旧版本不沿用、用备份里那时的：
 * 旧程序会把自带技能、钩子信任那些再放回去，带着「清过了」更新回来就再也不清，Codex 一直读着旧的那几份
 */
export const CLEANUP_MARKS = [
  'config/outside-cleanup.json', // server/cli/outside-cleanup.ts
  'config/bundled-skills-moved.json', // server/skills/store-move.ts
]

/** 新的一份已经写在 root 里、还没换上：把要被换掉的账本改成本机现在的，本机没有的就不带 */
export async function keepMachineFiles(dataDir: string, root: string, paths: string[], why: SwapWhy) {
  for (const rel of why === 'rollback' ? MACHINE_FILES : [...MACHINE_FILES, ...CLEANUP_MARKS]) {
    if (!paths.some((p) => rel === p || rel.startsWith(`${p}/`))) continue
    const from = path.join(dataDir, rel)
    const to = path.join(root, rel)
    await rm(to, { force: true })
    if (!existsSync(from)) continue
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(from, to)
  }
}
