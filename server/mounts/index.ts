/**
 * 「挂载到 Agent」（ADR 0108）：在 Agent 的全局说明文件里写、换、删面板的那一个标记块（shared/mounts/block.ts）。
 * 这是用户在面板里明确操作才发生的外写，走外写入口的 global-doc 这一种（server/cli/outside.ts）并另记一本账
 * config/agent-mounts.json：写进了哪个文件、块的哈希。卸下只删账上有的块；块被手改过时先让界面问用户。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { CLIS, getCli, type CliDefinition } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import {
  applyMountBlock,
  findMountBlock,
  mountBlock,
  removeMountBlock,
  type MountStyle,
} from '../../shared/mounts/block.ts'
import type { MountRow, MountStatus } from '../../shared/mounts/schema.ts'
import { expandHome } from '../cli/extras.ts'
import { noteOutside, outsideScope } from '../cli/outside.ts'
import { log } from '../log.ts'
import { sharedDocPath, writeSharedDoc } from '../shared-doc/index.ts'
import { dataPath, readJson, writeJsonAtomic } from '../store.ts'

const MountRecord = z.object({
  file: z.string(),
  /** 面板写进去的那个块的哈希：对不上就是被手改过 */
  hash: z.string(),
  style: z.enum(['import', 'pointer'] satisfies MountStyle[]),
  at: z.string(),
  /** 挂载时在块前面补的换行数（shared/mounts/block.ts 的 mountPad）：卸下时照数删，文件和挂载前一模一样 */
  pad: z.number().int().min(0).optional(),
})
type Ledger = Record<string, z.infer<typeof MountRecord>>

const LEDGER = () => dataPath('config/agent-mounts.json')
const slash = (p: string) => p.replaceAll('\\', '/')
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const readLedger = async () => ((await readJson(LEDGER())) ?? {}) as Ledger
const mountable = () => CLIS.filter((d) => d.globalDoc)
const fileOf = (d: CliDefinition) => expandHome(d.globalDoc!)
const read = (file: string) => readFile(file, 'utf8').catch(() => '')

/** 顶替全局说明的那个文件，有内容才算（空文件 CLI 照旧读原来的）：那一段写得再对，这个 Agent 也读不到 */
async function overrideOf(d: CliDefinition): Promise<string | undefined> {
  if (!d.globalDocOverride) return undefined
  const file = expandHome(d.globalDocOverride)
  return (await read(file)).trim() ? slash(file) : undefined
}

/**
 * 指引里写的路径：在用户目录下面的写成 ~/…（导入语法认它，换了用户名也不用改），其余写完整路径；一律用 /
 */
function docPathFor(d: CliDefinition): string {
  const full = sharedDocPath()
  const home = slash(homedir())
  return d.globalDocImport && full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full
}

const blockFor = (d: CliDefinition) => mountBlock({ docPath: docPathFor(d), importSyntax: d.globalDocImport })

async function rowOf(d: CliDefinition, ledger: Ledger): Promise<MountRow> {
  const file = fileOf(d)
  const block = blockFor(d)
  const current = findMountBlock(await read(file))
  const rec = ledger[d.id]
  const overriddenBy = await overrideOf(d)
  let status: MountStatus = 'unmounted'
  if (rec && !current) status = 'missing'
  else if (current && rec && sha(current) !== rec.hash) status = 'changed'
  // 文件里有块、账上没有：别的面板数据目录写的，或账本丢了。当成手改过，动它之前先问
  else if (current && !rec) status = 'changed'
  else if (current && current !== block) status = 'stale'
  else if (current) status = 'mounted'
  return {
    cli: d.id,
    name: d.name,
    file: slash(file),
    style: d.globalDocImport ? 'import' : 'pointer',
    status,
    installed: existsSync(path.dirname(file)),
    block,
    ...(current && status !== 'mounted' && { current }),
    ...(overriddenBy && { overriddenBy }),
    ...(rec && { at: rec.at }),
  }
}

export async function mountRows(): Promise<MountRow[]> {
  const ledger = await readLedger()
  return Promise.all(mountable().map((d) => rowOf(d, ledger)))
}

const defOf = (cli: string) => {
  const d = getCli(cli)
  if (!d?.globalDoc) throw new Error(t('这个 Agent 没有全局说明文件，挂载不了：{cli}', { cli }))
  return d
}

/** 先写到旁边再换上：Agent 正在启动时不会读到写了一半的文件 */
async function writeOutside(file: string, text: string) {
  await noteOutside(file)
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.agent-panel-${process.pid}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, file)
}

const CHANGED = () => t('文件里面板的那一段被改过了，确认后再继续')

/** 挂载，或把已有的块换成最新的 */
export async function mountAgent(cli: string, force = false): Promise<void> {
  const d = defOf(cli)
  const ledger = await readLedger()
  const row = await rowOf(d, ledger)
  if (row.status === 'changed' && !force) throw new Error(CHANGED())
  // 指引指向的文件要先在：第一次挂载可能早于启动时的那次生成
  await writeSharedDoc()
  const file = fileOf(d)
  const text = await read(file)
  const applied = applyMountBlock(text, row.block)
  await outsideScope(cli, 'global-doc', () => writeOutside(file, applied.text))
  ledger[cli] = {
    file: slash(file),
    hash: sha(row.block),
    style: row.style,
    at: new Date().toISOString(),
    // 原位换块时沿用第一次挂载记的那个数
    pad: applied.pad ?? ledger[cli]?.pad,
  }
  await writeJsonAtomic(LEDGER(), ledger)
  log.info('mounts', `已挂载到 ${d.name}`, { file: slash(file), style: row.style })
}

/** 卸下：删掉块；删完文件空了就删文件。账上没有、文件里也没有块时什么都不做 */
export async function unmountAgent(cli: string, force = false): Promise<void> {
  const d = defOf(cli)
  const ledger = await readLedger()
  const row = await rowOf(d, ledger)
  if (row.status === 'changed' && !force) throw new Error(CHANGED())
  const file = fileOf(d)
  const text = await read(file)
  if (findMountBlock(text)) {
    const next = removeMountBlock(text, ledger[cli]?.pad)
    await outsideScope(cli, 'global-doc', async () => {
      if (next) await writeOutside(file, next)
      else {
        await noteOutside(file)
        await rm(file, { force: true })
      }
    })
  }
  delete ledger[cli]
  await writeJsonAtomic(LEDGER(), ledger)
  log.info('mounts', `已从 ${d.name} 卸下`, { file: slash(file) })
}

/** 全部卸下：手改过的不动（留给用户在页面上逐个确认） */
export async function unmountAll(): Promise<void> {
  for (const row of await mountRows())
    if (row.status !== 'unmounted' && row.status !== 'changed') await unmountAgent(row.cli)
}

/** 这个 Agent 挂着面板（账上有）：面板启动它时在系统提示词里加一句「跳过那一段指引」 */
export async function isMounted(cli: string): Promise<boolean> {
  return !!(await readLedger())[cli]
}

/**
 * 别处来的一份账（备份里的）里，和这台电脑上现在的样子对得上的那几条：写在同一个文件、块还是记的那一段。
 * 换了空的数据目录再导入自己的备份时用（server/backup/machine-files.ts）；对不上的不认，免得卸下时删掉用户自己写的
 */
export async function mountsStillHere(raw: unknown): Promise<Ledger> {
  const out: Ledger = {}
  const list = raw && typeof raw === 'object' ? Object.entries(raw) : []
  for (const [cli, value] of list) {
    const d = getCli(cli)
    const rec = MountRecord.safeParse(value)
    if (!d?.globalDoc || !rec.success || rec.data.file !== slash(fileOf(d))) continue
    const block = findMountBlock(await read(fileOf(d)))
    if (block && sha(block) === rec.data.hash) out[cli] = rec.data
  }
  return out
}
