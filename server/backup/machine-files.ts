/**
 * 「面板在这台电脑上动过哪些面板外的东西」的账本：整份换数据（导入备份、还原、退回旧版本）时沿用本机现在的。
 * 它们记的是 Agent 目录、CLI 配置文件里现在的样子，那些东西不在数据目录里、不会跟着换：
 * 账本换成别的电脑或以前的，已经装出去的技能、挂载、写进 CLI 配置的 MCP 就认不出是面板放的，更新和卸载都做不了
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

export const MACHINE_FILES = [
  'config/agent-installs.json', // 技能装到了哪些 Agent（server/skills/agent-install.ts）
  'config/agent-mounts.json', // 挂载到 Agent 的标记块（server/mounts/index.ts）
  'config/outside-writes.json', // 面板外写过哪些文件（server/cli/outside.ts）
  'config/outside-cleanup.json', // 面板外的旧东西清到哪一步（server/cli/outside-cleanup.ts）
  'config/plugin-mcp-fallback.json', // 插件写进 CLI 全局配置的 MCP（server/plugins/declared-sync.ts）
  'config/deploy-docs.json', // 以前部署写的全局说明的哈希（server/deploy.ts）
  'config/bundled-skills-installed.json', // 以前装进 Agent 目录的自带技能的指纹（server/skills/installed-record.ts）
  'config/bundled-skills-moved.json', // 那次搬迁做过没有（server/skills/store-move.ts）
]

/** 新的一份已经写在 root 里、还没换上：把要被换掉的账本改成本机现在的，本机没有的就不带 */
export async function keepMachineFiles(dataDir: string, root: string, paths: string[]) {
  for (const rel of MACHINE_FILES) {
    if (!paths.some((p) => rel === p || rel.startsWith(`${p}/`))) continue
    const from = path.join(dataDir, rel)
    const to = path.join(root, rel)
    await rm(to, { force: true })
    if (!existsSync(from)) continue
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(from, to)
  }
}
