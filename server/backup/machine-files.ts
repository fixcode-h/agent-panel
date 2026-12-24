/**
 * 「面板在这台电脑上动过哪些面板外的东西」的账本：整份换数据（导入备份、还原、退回旧版本）时沿用本机现在的。
 * 它们记的是 Agent 目录、CLI 配置文件里现在的样子，那些东西不在数据目录里、不会跟着换：
 * 账本换成别的电脑或以前的，已经装出去的技能、挂载、写进 CLI 配置的 MCP 就认不出是面板放的，更新和卸载都做不了
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { SwapWhy } from '../../shared/data.ts'
import { mountsStillHere } from '../mounts/index.ts'
import { installsStillHere } from '../skills/agent-install.ts'
import { log } from '../log.ts'
import { writeJsonAtomic } from '../store.ts'

export const MACHINE_FILES = [
  'config/agent-installs.json', // 技能装到了哪些 Agent（server/skills/agent-install.ts）
  'config/agent-mounts.json', // 挂载到 Agent 写过的每一处（server/mounts/ledger.ts）；勾选 mount-picks.json 跟着备份走
  'config/outside-writes.json', // 面板外写过哪些文件（server/cli/outside.ts）
  'config/plugin-mcp-fallback.json', // 插件写进 CLI 全局配置的 MCP（server/plugins/declared-sync.ts）
  'config/deploy-docs.json', // 以前部署写的全局说明的哈希（server/deploy.ts）
  'config/bundled-skills-installed.json', // 以前装进 Agent 目录的自带技能的指纹（server/skills/installed-record.ts）
]

/**
 * 本机还没有这份账本时（同一台电脑换了空的数据目录，再导入自己的备份），能按内容核对的几份接用备份里的：
 * 只留和这台电脑上现在的样子对得上的条目。一条都不接的话，装过的技能、挂载认不出是面板放的，更新和卸载都做不了；
 * 不核对就接，别的电脑的备份会让面板去动根本不是它放的东西。没有内容可核对的几份照旧不带
 */
const STILL_HERE: Record<string, (raw: unknown) => Promise<object>> = {
  'config/agent-installs.json': installsStillHere,
  'config/agent-mounts.json': mountsStillHere,
}

/** 备份里的这份账本核对过还能用的部分；没有、读不出来、一条都对不上时返回空，就当没有账本 */
async function stillHere(rel: string, file: string): Promise<object | undefined> {
  const check = STILL_HERE[rel]
  if (!check || !existsSync(file)) return undefined
  try {
    const kept = await check(JSON.parse(await readFile(file, 'utf8')))
    return Object.keys(kept).length ? kept : undefined
  } catch (e) {
    log.warn('backup', '备份里的账本读不出来，当成没有', { rel, error: String(e) })
    return undefined
  }
}

/**
 * 旧版本放在面板外的东西清到哪一步了，只在程序不换时沿用。退回旧版本不沿用、用备份里那时的：
 * 旧程序会把自带技能、钩子信任那些再放回去，带着「清过了」更新回来就再也不清，Codex 一直读着旧的那几份
 */
export const CLEANUP_MARKS = [
  'config/outside-cleanup.json', // server/cli/outside-cleanup.ts
  'config/bundled-skills-moved.json', // server/skills/store-move.ts
]

/** 新的一份已经写在 root 里、还没换上：把要被换掉的账本改成本机现在的；本机没有的，备份里能核对上的留下（STILL_HERE），其余不带 */
export async function keepMachineFiles(dataDir: string, root: string, paths: string[], why: SwapWhy) {
  for (const rel of why === 'rollback' ? MACHINE_FILES : [...MACHINE_FILES, ...CLEANUP_MARKS]) {
    if (!paths.some((p) => rel === p || rel.startsWith(`${p}/`))) continue
    const from = path.join(dataDir, rel)
    const to = path.join(root, rel)
    const kept = existsSync(from) ? undefined : await stillHere(rel, to)
    await rm(to, { force: true })
    // 挂载的账本里有写进 Agent 配置的 MCP 条目原文，可能带令牌：和平时一样只给自己读
    if (kept) await writeJsonAtomic(to, kept, false, 0o600)
    if (!existsSync(from)) continue
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(from, to)
  }
}
