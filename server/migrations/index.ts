import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { BACKUP_ROOT, inSnapshot, listSnapshots, settleSnapshots, takeSnapshot } from '../backup/snapshot.ts'
import { currentVersion } from '../paths/app.ts'
import { DATA_DIR, DATA_FILES } from '../store.ts'
import { flowAsk } from './0014-flow-ask.ts'
import { cherryPickTargets } from './0015-cherry-pick-targets.ts'
import { waitAfterWatch } from './0016-wait-after-watch.ts'
import { deploySkillsAlways } from './0017-deploy-skills-always.ts'
import { imageSettingsToPlugins } from './0018-image-settings-to-plugins.ts'
import { modelOverrideToRun } from './0019-model-override-to-run.ts'
import { commandTimesToRules } from './0020-command-times-to-rules.ts'
import { frpAutoConnectOff } from './0021-frp-auto-connect-off.ts'
import { projectSkillsToPanel } from './0022-project-skills-to-panel.ts'
import { taskGrants } from './0023-task-grants.ts'
import { endedRuns } from './0024-ended-runs.ts'
import { retiredSkills } from './0025-retired-skills.ts'
import { agentMounts } from './0026-agent-mounts.ts'
import { gametestSkill } from './0027-gametest-skill.ts'
import { globalTiers } from './0028-global-tiers.ts'
import { apiKeys } from './0029-api-keys.ts'
import { markOlderWriter, migrateFrom, readDataVersion, writeDataVersion } from './version-file.ts'

export { readDataVersion } from './version-file.ts'

/**
 * 数据目录的一次性迁移（重构文档第 6 条，ADR 见 docs/adr）。
 *
 * 数据目录里的 `data-version.json` 记着数据已经是第几版。启动时（拿到单实例锁之后、读任何数据之前）
 * 按版本号依次跑还没跑过的迁移，每跑完一个就把版本号写回去；迁移过的数据之后读的时候不用再转换。
 *
 * 规矩：
 * - 迁移按 `NNNN-名字.ts` 放在这个目录，在下面的 MIGRATIONS 里按顺序登记，版本号只增不改。
 * - 每个迁移必须幂等：跑到一半失败（文件被占用、断电）下次启动从头再跑一遍这个版本，导入备份后也会从最低升级起点重跑一遍。
 * - 跑第一个迁移之前先整份备份一次（server/backup/snapshot.ts），退回旧版本时用它把数据一起换回去。
 *   新迁移要改的文件不在 SNAPSHOT_PATHS 里就加进去。
 * - 改任何文件之前照样 `ctx.backup(file)`（整份复制）或 `ctx.moveToBackup(file)`（挪走原文件），
 *   备份在 `backup/<NNNN>-<名字>/` 下、保持原来的相对路径；整份备份里已经有的不再复制第二遍。只留最近 BACKUP_KEEP 个版本的。
 * - 每个迁移写 `older`：退回到不认识这一版的程序时用户会少看到什么。
 * - 只保留最近 MIGRATIONS_KEEP 个迁移：更老的删掉后，数据还停在更早版本的安装拒绝直接升级，
 *   提示先装一个中间版本（见 runMigrations 的 tooOld）。
 * - 2026-12-10 用户定最低升级起点 v0.29.150（数据版本 13）：0001–0013 删掉，更早的数据要先装一个
 *   v0.29.150 以后、这一版之前的版本启动一次。导入备份也只收 v0.29.150 以后导出的：更旧的导入前就拒绝（server/backup/version.ts），
 *   收下的从 MIN_DATA_VERSION 重跑一遍。
 */
export interface MigrationCtx {
  dataDir: string
  /** 改一个文件之前把原样复制一份到这个版本的备份目录（同一个文件只备份第一次的样子） */
  backup(file: string): Promise<void>
  /** 把原文件整个挪进备份目录（转换成新文件后旧文件就不要了时用，不占双份空间） */
  moveToBackup(file: string): Promise<void>
  /** 写进启动日志 */
  log(msg: string): void
}

export interface Migration {
  version: number
  name: string
  /**
   * 退回到不认识这一版数据的旧程序时，用户会看不到什么、哪里要重来（一句话，退回前的确认框和页面提示都用它）。
   * 写成函数：显示时才取，跟着界面语言走。MIGRATIONS 里的每个都要有（migrations.test.ts 会核对），测试里自己拼的可以不写
   */
  older?: () => string
  run(ctx: MigrationCtx): Promise<void>
}

export const MIGRATIONS: Migration[] = [
  flowAsk,
  cherryPickTargets,
  waitAfterWatch,
  deploySkillsAlways,
  imageSettingsToPlugins,
  modelOverrideToRun,
  commandTimesToRules,
  frpAutoConnectOff,
  projectSkillsToPanel,
  taskGrants,
  endedRuns,
  retiredSkills,
  agentMounts,
  gametestSkill,
  globalTiers,
  apiKeys,
]
/** 当前代码认识的数据版本 */
export const DATA_VERSION = MIGRATIONS.at(-1)!.version
/** 能直接升级的最老数据版本：v0.29.150 的数据版本（再老的拒绝启动，见 runMigrations 的 tooOld） */
export const MIN_DATA_VERSION = MIGRATIONS[0].version - 1
/** 更旧的数据先用哪个版本转一道：它的数据版本就是 MIN_DATA_VERSION，0001 起的迁移都还在。改 MIGRATIONS 的起点时一起改 */
export const UPGRADE_FROM = 'v0.29.150'
/** 最多保留多少个迁移（超过就删最老的，见上面的规矩）；只是约定，lint 不拦 */
export const MIGRATIONS_KEEP = 20
/** 逐个文件的备份（整份备份没留成、或不在它范围里的文件）只留最近几个版本的 */
const BACKUP_KEEP = 3

/** 数据目录里有没有用户数据（设置、角色、项目、对话）：没有版本文件、也没有这些的是新装 */
export const hasUserData = (dataDir: string) =>
  [...Object.values(DATA_FILES), 'projects', 'chats', 'tasks'].some((f) => existsSync(path.join(dataDir, f)))

export type MigrationResult = {
  from: number
  to: number
  ran: string[]
  /** 数据是更新版本写的（降级了）：没动任何东西 */
  newer?: boolean
  /** 数据版本太老，这一版已经没有能接上的迁移：调用方应该拒绝启动 */
  tooOld?: boolean
  /** 哪个迁移失败了：版本号停在它之前，下次启动再试 */
  failed?: { version: number; name: string; error: string }
}

const pad = (n: number) => String(n).padStart(4, '0')

/**
 * 依次跑还没跑过的迁移。from 给了就从这个版本重跑（导入备份后传 MIN_DATA_VERSION）。
 * 一个迁移失败就停下、不再跑后面的，版本号停在它之前；不抛错：读数据的地方对没迁完的旧格式还有兜底，
 * 面板照样能起来，下次启动再试
 */
export async function runMigrations(
  opts: { dataDir?: string; from?: number; migrations?: Migration[]; log?: (msg: string) => void } = {},
): Promise<MigrationResult> {
  const dataDir = opts.dataDir ?? DATA_DIR
  const list = opts.migrations ?? MIGRATIONS
  const say = opts.log ?? ((msg: string) => console.log(msg))
  const latest = list.at(-1)?.version ?? 0
  const { missing, ...file } = await readDataVersion(dataDir)
  // 新装：没有可迁的数据，直接记成最新版本（以前是从 0 跑一遍空迁移；0001–0013 删掉后从 0 会被当成太老）
  if (missing && opts.from === undefined && !hasUserData(dataDir)) {
    file.version = latest
    await writeDataVersion(dataDir, file)
    return { from: 0, to: latest, ran: [] }
  }
  const oldest = list[0]?.version ?? 1
  const from = opts.from ?? migrateFrom(file, oldest - 1)
  const res: MigrationResult = { from, to: from, ran: [] }
  if (opts.from === undefined && file.version > latest) {
    console.error(
      `数据目录 ${dataDir} 是更新版本的面板写的（数据版本 ${file.version}，这个版本只认识到 ${latest}）：不做迁移。` +
        '旧版本读新格式可能看不到部分对话，建议升级回新版本，或者在页面顶部的提示里还原升级前的备份',
    )
    // 接下来写的都是旧格式：记下来，升级回去时从这里起重跑
    await markOlderWriter(latest, dataDir)
    return { from: file.version, to: file.version, ran: [], newer: true }
  }
  if (from < oldest - 1) return { ...res, tooOld: true }
  // 只在真的要升数据版本时整份备份：导入备份后的重跑，旧数据已经整份留着；旧程序用过之后的重跑，数据还是同一版
  const whole = opts.from === undefined && file.version < latest && (await wholeBackup(dataDir, file.version, say))
  for (const m of list) {
    if (m.version <= from) continue
    const dir = path.join(dataDir, BACKUP_ROOT, `${pad(m.version)}-${m.name}`)
    const rel = (f: string) => path.relative(dataDir, f)
    const ctx: MigrationCtx = {
      dataDir,
      async backup(f) {
        if (whole && inSnapshot(rel(f))) return
        const dest = path.join(dir, rel(f))
        if (existsSync(dest) || !existsSync(f)) return
        await mkdir(path.dirname(dest), { recursive: true })
        await copyFile(f, dest)
      },
      async moveToBackup(f) {
        if (!existsSync(f)) return
        let dest = path.join(dir, rel(f))
        // 同一个文件挪过一次了（导入旧备份后又出现）：换个名字，不能盖掉第一次的备份
        for (let i = 2; existsSync(dest); i++) dest = path.join(dir, `${rel(f)}.${i}`)
        await mkdir(path.dirname(dest), { recursive: true })
        await rename(f, dest)
      },
      log: (msg) => say(`[数据迁移 ${pad(m.version)}] ${msg}`),
    }
    try {
      await m.run(ctx)
    } catch (e) {
      const error = String((e as Error)?.message ?? e)
      console.error(`数据迁移 ${pad(m.version)}-${m.name} 失败，停在版本 ${res.to}，下次启动再试：${error}`)
      return { ...res, failed: { version: m.version, name: m.name, error } }
    }
    // 旧程序用过之后的重跑：版本号不往回退，跑到一半失败时下次照样从 olderWriter 起
    file.version = opts.from === undefined ? Math.max(file.version, m.version) : m.version
    file.history.push({
      version: m.version,
      name: m.name,
      at: new Date().toISOString(),
      app: currentVersion(),
      ...(m.older ? { older: m.older() } : {}),
    })
    await writeDataVersion(dataDir, file)
    res.to = m.version
    res.ran.push(`${pad(m.version)}-${m.name}`)
  }
  if (file.olderWriter !== undefined) {
    delete file.olderWriter // delete-ok: 版本文件，不是 Task
    await writeDataVersion(dataDir, file)
  }
  if (res.ran.length) await pruneBackups(dataDir)
  await settleSnapshots(dataDir).catch((e) => console.error(`整理升级前的备份失败：${(e as Error).message}`))
  return res
}

/**
 * 跑迁移之前整份备份一次。上次没迁完的接着迁：沿用那一份，不拿迁了一半的数据再留。
 * 留不成（磁盘满、文件被占用）照样升级，退回逐个文件备份的老办法；退回旧版本时会说没有能还原的备份
 */
async function wholeBackup(dataDir: string, version: number, say: (msg: string) => void) {
  try {
    if ((await listSnapshots(dataDir)).some((s) => !s.done && s.dataVersion <= version)) return true
    say('升级数据格式之前先留一份备份…')
    const s = await takeSnapshot(version, dataDir)
    say(`已备份到 ${s.dir}（${s.files} 个文件，${Math.ceil(s.stored / 1024)} KB）`)
    return true
  } catch (e) {
    console.error(`升级前没能整份备份，改成逐个文件留：${(e as Error).message}`)
    return false
  }
}

/** 备份目录只留最近 BACKUP_KEEP 个版本的（目录名开头是版本号） */
async function pruneBackups(dataDir: string) {
  const root = path.join(dataDir, BACKUP_ROOT)
  const dirs = (await readdir(root).catch(() => [] as string[])).filter((d) => /^\d{4}-/.test(d)).sort()
  for (const d of dirs.slice(0, Math.max(0, dirs.length - BACKUP_KEEP)))
    await rm(path.join(root, d), { recursive: true, force: true }).catch(() => {})
}
