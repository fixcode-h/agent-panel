/**
 * 设置里的「部署」：全局说明默认在每次启动 CLI 时随系统提示词带上（globalDocFor），打开「也写进全局文件」才写进各 CLI 的用户目录；
 * 选中的自带 Skill 放到 ~/.agents/skills/<分类>/<名字>/。
 * 配置存在 config/deploy.json；全局说明的 AI 生成 / 优化复用项目说明文件的那套任务（/doc-jobs 查进度）。
 */
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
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
  type DeployStatus,
  type SkillUpdates,
} from '../shared/deploy.ts'
import { expandHome } from './cli/extras.ts'
import { log } from './log.ts'
import { dataPath, readJson, writeJsonAtomic } from './store.ts'
import { getSettings } from './settings.ts'
import { writeTextFile } from './file-format.ts'
import { cliSettings } from '../shared/settings.ts'

const FILE = dataPath('config/deploy.json')
/** 面板写进各 CLI 全局文件的内容哈希（按路径）：关掉「也写进全局文件」时只删面板写的，用户改过的留着 */
const WRITTEN = dataPath('config/deploy-docs.json')
const sha = (s: string) => createHash('sha1').update(s).digest('hex')
const readWritten = async () => ((await readJson(WRITTEN)) ?? {}) as Record<string, string>
const docClis = () => CLIS.filter((d) => d.globalDoc)
const docPath = (d: CliDefinition) => expandHome(d.globalDoc!)
const skillRoot = () => expandHome(SKILL_TARGET)

/** 没保存过时：全局说明用内置的通用约束，CLI 选用户目录已经存在的（装过的） */
async function loadConfig(): Promise<DeployConfig> {
  const raw = await readJson(FILE)
  const c = DeployConfig.safeParse(raw ?? {})
  const cfg = c.success ? c.data : DeployConfig.parse({})
  if (raw === undefined) cfg.agentsMd = deployTemplate()
  if (!cfg.clis.length) {
    const settings = await getSettings()
    cfg.clis = docClis()
      .filter((d) => cliSettings(settings, d.id).enabled && existsSync(path.dirname(docPath(d))))
      .map((d) => d.id)
  }
  return cfg
}

async function fileStatus(file: string, content: string): Promise<DeployStatus> {
  const cur = await readFile(file, 'utf8').catch(() => null)
  return cur === null ? 'missing' : cur === content ? 'same' : 'changed'
}

async function state(): Promise<DeployState> {
  const config = await loadConfig()
  const settings = await getSettings()
  // 部署不再放技能（ADR 0100）：每个对话都要带的技能在「Agent 工具 → 技能」设，以前勾的迁移时并过去了
  const content = composeAgentsMd(config.agentsMd, [])
  // 停用的 CLI 不在部署目标里出现
  const targets = await Promise.all(
    docClis()
      .filter((d) => cliSettings(settings, d.id).enabled)
      .map(async (d) => ({
        cli: d.id,
        name: d.name,
        path: docPath(d),
        status: await fileStatus(docPath(d), content),
      })),
  )
  return { config, template: deployTemplate(), skillRoot: skillRoot(), skills: [], targets }
}

/**
 * 自带技能要不要手动更新：不用了——数据目录里的自动装、总是最新，部署也不再放技能（用户定 2026-12-06，ADR 0100）。
 * 接口留着给旧页面，永远是空的
 */
export async function skillUpdates(_picked?: string[]): Promise<SkillUpdates> {
  return { shared: [], deployed: [] }
}

export async function deploy(run: DeployRun): Promise<DeployResult> {
  // 只管全局说明；技能不再往 ~/.agents/skills 放（ADR 0100），以前放的由「整理 Agent 目录」处理
  const out: DeployResult = { skills: [], kept: [], removed: [], docs: [] }
  const content = composeAgentsMd(run.agentsMd, [])
  // 默认不写 CLI 的目录：启动时带上，以前写进去的清掉
  if (!run.writeFiles) out.docs.push(...(await cleanupDocs(content)))
  else if (content.trim())
    for (const d of docClis().filter((x) => run.clis.includes(x.id))) {
      const file = docPath(d)
      const s = await fileStatus(file, content)
      if (s === 'same') {
        out.docs.push({ cli: d.id, path: file, result: 'same' })
        continue
      }
      await mkdir(path.dirname(file), { recursive: true })
      // 原来的文件可能是用户自己写的，先备份
      const backup = s === 'changed' ? `${file}.bak` : undefined
      if (backup) await copyFile(file, backup)
      // 全局说明也按设置里的文件格式写：默认 UTF-8 无 BOM + LF
      await writeTextFile(file, content, (await getSettings()).fileFormat)
      await noteWritten(file)
      out.docs.push({ cli: d.id, path: file, result: s === 'missing' ? 'created' : 'updated', backup })
    }
  log.info('deploy', '部署完成', {
    skills: out.skills.length,
    removed: out.removed.length,
    docs: out.docs.filter((x) => x.result !== 'same').length,
  })
  return out
}

/** 记下面板写进去的内容（读回磁盘上的，写文件时可能按设置换了换行和 BOM） */
async function noteWritten(file: string) {
  const text = await readFile(file, 'utf8').catch(() => null)
  if (text === null) return
  await writeJsonAtomic(WRITTEN, { ...(await readWritten()), [file]: sha(text) })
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

/** 这次要带给 CLI 的全局说明正文（含技能清单） */
async function composedDoc(config: DeployConfig) {
  return composeAgentsMd(config.agentsMd, [])
}

// 模块状态：运行时，进程里第一次启动 CLI 时清一次旧的全局文件；重启后再清一次，清过的不会再动
let cleaned: Promise<unknown> | undefined
/**
 * 启动 CLI 时带上的全局说明：选了这个 CLI、没打开「也写进全局文件」时返回正文，否则为空（CLI 自己读它的文件）。
 * 第一次调用时顺手清掉以前写进 CLI 目录的那份，免得同一份说明读两遍
 */
export async function globalDocFor(cliId: string): Promise<string> {
  // 没保存过「部署」设置的用户（从没部署过）不带：loadConfig 会按内置模板补一份，那只是页面上的默认值
  if ((await readJson(FILE)) === undefined) return ''
  const config = await loadConfig()
  if (config.writeFiles || !config.clis.includes(cliId) || !docClis().some((d) => d.id === cliId)) return ''
  const content = await composedDoc(config)
  cleaned ??= cleanupDocs(content).catch((e) =>
    log.warn('deploy', '清理 CLI 全局文件失败', { error: (e as Error).message }),
  )
  await cleaned
  return content.trim()
}

export function deployApi(deps: {
  startDoc: (c: Context, input: GlobalDocOptimize & { path: string; prompt: string }, dir: string) => Promise<Response>
}) {
  const bad = (c: Context, error: string) => c.json({ error }, 400)
  const save = async (raw: unknown) => {
    const p = DeployConfig.safeParse(raw)
    if (!p.success) throw new Error(z.prettifyError(p.error))
    // 以前部署的那份是按改之前的正文写的：新旧两份都认，不然改了正文再保存就认不出来了
    const before = await loadConfig()
    await writeJsonAtomic(FILE, p.data)
    if (!p.data.writeFiles) await cleanupDocs(await composedDoc(p.data), await composedDoc(before))
    return p.data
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
        await save(p.data)
        // 没启用的 CLI 不写（页面上也不能选）
        const settings = await getSettings()
        const result = await deploy({ ...p.data, clis: p.data.clis.filter((id) => cliSettings(settings, id).enabled) })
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
