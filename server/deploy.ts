/**
 * 设置里的「全局说明」：每次启动 CLI 时随系统提示词带上（globalDocFor），不写进各 CLI 的用户目录（ADR 0104：面板的内容不往外放）。
 * 只管用户自己写的：内置的「通用约束」随角色带，没写就是空（以前预填整份内置约束，存下来的在 ./docs/own-global-doc.ts 认出来去掉）。
 * 以前有个「也写进全局文件」的开关，写进去的那份这里负责清掉（cleanupDocs）。
 * 配置存在 config/deploy.json；全局说明的 AI 生成 / 优化复用项目说明文件的那套任务（/doc-jobs 查进度）。
 */
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { CLIS, type CliDefinition } from '../shared/clis.ts'
import {
  composeAgentsMd,
  DeployConfig,
  DeployRun,
  deployTemplate,
  GlobalDocOptimize,
  globalDocPrompt,
  SKILL_TARGET,
  type DeployResult,
  type DeployState,
  type SkillUpdates,
} from '../shared/deploy.ts'
import { expandHome } from './cli/extras.ts'
import type { CleanupItem } from '../shared/cli/outside-cleanup.ts'
import { log } from './log.ts'
import { ownGlobalDoc } from './docs/own-global-doc.ts'
import { dataPath, readJson, writeJsonAtomic } from './store.ts'
import { getSettings } from './settings.ts'
import { cliSettings } from '../shared/settings.ts'

const FILE = dataPath('config/deploy.json')
/** 面板以前写进各 CLI 全局文件的内容哈希（按路径）：清理时只删面板写的，用户改过的留着 */
const WRITTEN = dataPath('config/deploy-docs.json')
const sha = (s: string) => createHash('sha1').update(s).digest('hex')
const readWritten = async () => ((await readJson(WRITTEN)) ?? {}) as Record<string, string>
const docClis = () => CLIS.filter((d) => d.globalDoc)
const docPath = (d: CliDefinition) => expandHome(d.globalDoc!)
const skillRoot = () => expandHome(SKILL_TARGET)

/** 存盘的原样；没保存过、读不进来都是空的 */
async function savedConfig(): Promise<DeployConfig> {
  const c = DeployConfig.safeParse((await readJson(FILE)) ?? {})
  return c.success ? c.data : DeployConfig.parse({})
}

/** 全局说明只留用户自己写的；没选过 CLI 时选用户目录已经存在的（装过的） */
async function loadConfig(): Promise<DeployConfig> {
  const saved = await savedConfig()
  const cfg = { ...saved, agentsMd: ownGlobalDoc(saved.agentsMd) }
  if (!cfg.clis.length) {
    const settings = await getSettings()
    cfg.clis = docClis()
      .filter((d) => cliSettings(settings, d.id).enabled && existsSync(path.dirname(docPath(d))))
      .map((d) => d.id)
  }
  return cfg
}

async function state(): Promise<DeployState> {
  const config = await loadConfig()
  const settings = await getSettings()
  // 部署不再放技能（ADR 0100）：每个对话都要带的技能在「Agent 工具 → 技能」设，以前勾的迁移时并过去了
  // 停用的 CLI 不在列表里出现
  const targets = docClis()
    .filter((d) => cliSettings(settings, d.id).enabled)
    .map((d) => ({ cli: d.id, name: d.name }))
  return { config, skillRoot: skillRoot(), skills: [], targets }
}

/**
 * 自带技能要不要手动更新：不用了——数据目录里的自动装、总是最新，部署也不再放技能（用户定 2026-12-06，ADR 0100）。
 * 接口留着给旧页面，永远是空的
 */
export async function skillUpdates(_picked?: string[]): Promise<SkillUpdates> {
  return { shared: [], deployed: [] }
}

/**
 * 清掉面板以前写进 CLI 全局文件的全局说明：内容和面板写的一样（记过哈希的，或者和现在要带的一样）才删，
 * 当初写的时候备份过用户原来的文件（.bak）就换回去；用户改过的留着，报 kept
 */
export async function cleanupDocs(...contents: string[]): Promise<DeployResult['docs']> {
  const written = await readWritten()
  const out: DeployResult['docs'] = []
  let changed = false
  for (const d of docClis()) {
    const file = docPath(d)
    const cur = await readFile(file, 'utf8').catch(() => null)
    if (cur === null) continue
    const ours = written[file] === sha(cur) || contents.some((c) => !!c.trim() && cur === c)
    if (!ours) {
      // 记过面板写的、后来用户自己改了：留着，提示一下；从没写过的是用户自己的文件，不提
      if (written[file]) out.push({ cli: d.id, path: file, result: 'kept' })
      continue
    }
    await rm(file, { force: true })
    const backup = `${file}.bak`
    const restored = existsSync(backup)
    if (restored) await rename(backup, file)
    out.push({ cli: d.id, path: file, result: 'removed', restored })
    if (written[file]) {
      delete written[file]
      changed = true
    }
  }
  if (changed) await writeJsonAtomic(WRITTEN, written)
  if (out.length) log.info('deploy', '清掉了以前写进 CLI 全局文件的全局说明', { docs: out })
  return out
}

/** 升级后清一次以前写进 CLI 全局文件的全局说明，结果交给清理报告（server/cli/outside-cleanup.ts） */
export async function cleanupOldGlobalDocs(): Promise<CleanupItem[]> {
  const docs = await cleanupDocs(...(await writtenBefore()))
  return docs.map((d) => ({
    kind: 'global-doc' as const,
    path: d.path,
    result: d.result === 'kept' ? ('kept' as const) : d.restored ? ('restored' as const) : ('removed' as const),
  }))
}

/**
 * 以前可能写进 CLI 目录的正文：没记过哈希的只能按内容认，要拿存盘的原样比（那时整份内置约束也写了进去），
 * 不能拿去掉内置部分之后的比，不然那份旧文件认不出来、一直留在 CLI 目录里
 */
async function writtenBefore(...bodies: string[]) {
  return [...bodies, (await savedConfig()).agentsMd, deployTemplate()].map((x) => composeAgentsMd(x, []))
}

// 模块状态：运行时，进程里第一次启动 CLI 时清一次旧的全局文件；重启后再清一次，清过的不会再动
let cleaned: Promise<unknown> | undefined
/**
 * 启动 CLI 时带上的全局说明：选了这个 CLI 时返回正文，否则为空。
 * 第一次调用时顺手清掉以前写进 CLI 目录的那份，免得同一份说明读两遍
 */
export async function globalDocFor(cliId: string): Promise<string> {
  // 没保存过的从没部署过，CLI 目录里没有要清的
  if ((await readJson(FILE)) === undefined) return ''
  const config = await loadConfig()
  if (!config.clis.includes(cliId) || !docClis().some((d) => d.id === cliId)) return ''
  cleaned ??= writtenBefore()
    .then((all) => cleanupDocs(...all))
    .catch((e) => log.warn('deploy', '清理 CLI 全局文件失败', { error: (e as Error).message }))
  await cleaned
  return config.agentsMd.trim()
}

export function deployApi(deps: {
  startDoc: (c: Context, input: GlobalDocOptimize & { path: string; prompt: string }, dir: string) => Promise<Response>
}) {
  const bad = (c: Context, error: string) => c.json({ error }, 400)
  const save = async (raw: unknown) => {
    const p = DeployConfig.safeParse(raw)
    if (!p.success) throw new Error(z.prettifyError(p.error))
    // 以前部署的那份是按改之前的正文写的：新旧两份都认，不然改了正文再保存就认不出来了
    const ours = await writtenBefore(p.data.agentsMd)
    await writeJsonAtomic(FILE, p.data)
    return { data: p.data, docs: await cleanupDocs(...ours) }
  }
  return new Hono()
    .get('/', async (c) => c.json(await state()))
    .get('/updates', async (c) => c.json(await skillUpdates()))
    .put('/', async (c) => {
      try {
        await save(await c.req.json())
        return c.json(await state())
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    .post('/run', async (c) => {
      const p = DeployRun.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      try {
        // 保存时已经清过以前写进 CLI 目录的那份，把结果带回去给页面提示
        const { docs } = await save(p.data)
        const result: DeployResult = { skills: [], kept: [], removed: [], docs }
        return c.json({ result, state: await state() })
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    .post('/optimize', async (c) => {
      const p = GlobalDocOptimize.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const settings = await getSettings()
      // 说明里只提启用的 CLI
      const readers = docClis()
        .filter((d) => cliSettings(settings, d.id).enabled)
        .map((d) => d.name)
      // 在用户目录里只读运行：全局说明和具体项目无关
      return deps.startDoc(c, { ...p.data, path: 'AGENTS.md', prompt: globalDocPrompt(p.data, readers) }, homedir())
    })
}
