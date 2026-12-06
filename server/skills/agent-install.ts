/**
 * 把面板的技能（自带的、开着的插件带的）装到某个 Agent 自己的技能目录（ADR 0100）。
 *
 * 面板里的对话不用装：技能统一放数据目录 bundled-skills/，每轮按会话交给 CLI（server/skills/run-skills.ts）。
 * 这里只给用户点了「安装到 Agent」的情况：在面板外直接用这个 CLI 时也能读到。装出去的每一份记一笔账
 * （config/agent-installs.json：装到哪、装进去时的指纹），之后能看出「最新 / 旧版 / 你改过」，能更新、卸载；
 * 账上没有的目录面板一概不碰。
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { CLIS, getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { cliSettings } from '../../shared/settings.ts'
import { installDirOf, skillDirReaders } from '../../shared/skills/agent-dirs.ts'
import { portabilityOf, withOutsideNote, type PortabilityInfo } from '../../shared/skills/portability.ts'
import type { AgentInstallState, AgentSkillRow, AgentTarget } from '../../shared/skills/agent-install.ts'
import { entries, readTree, type Entry } from '../bundled-skills.ts'
import { expandHome } from '../cli/extras.ts'
import { log } from '../log.ts'
import { getSettings } from '../settings.ts'
import { dataPath, writeJsonAtomic } from '../store.ts'
import { treeHash } from './installed-record.ts'
import { moveToTrash } from './trash.ts'

const FILE = () => dataPath('config/agent-installs.json')

const Install = z.object({
  skill: z.string(),
  agent: z.string(),
  /** 装到的完整目录（展开过 ~） */
  dir: z.string(),
  /** bundled 或 plugin:<id>；manual 是插件按自己的目录装的（旧接口 installSkillToCli） */
  source: z.string(),
  /** 装进去时整棵树的指纹（treeHash） */
  hash: z.string(),
  at: z.string(),
})
type Install = z.infer<typeof Install>

let cache: Install[] | null = null // 模块状态：账本副本，改的时候和磁盘一起写，重启时重读

async function load(): Promise<Install[]> {
  if (cache) return cache
  let raw: unknown = []
  try {
    raw = JSON.parse(await readFile(FILE(), 'utf8'))
  } catch {
    // 没装过或者坏了：当一个都没装（目录里的东西不会因此被删，只是认不出是面板装的）
  }
  const p = z.array(Install).safeParse(raw)
  cache = p.success ? p.data : []
  return cache
}

async function save(list: Install[]) {
  await writeJsonAtomic(FILE(), list)
  cache = list
}

/** 测试用：换了数据目录后丢掉缓存 */
export function resetAgentInstallCache() {
  cache = null
}

const checkName = (name: string) => {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) throw new Error(t('技能名不对：{name}', { name }))
}

/** 这个 Agent 的安装目录（展开过）；CLI 不认识或没有用户级技能目录时抛错 */
export function agentSkillRoot(agent: string) {
  const def = getCli(agent)
  if (!def) throw new Error(t('不认识的 CLI：{cli}', { cli: agent }))
  const dir = installDirOf(def)
  if (!dir) throw new Error(t('{cli} 没有用户级的技能目录', { cli: def.name }))
  return expandHome(dir)
}

/** 能装的 Agent：启用了、有技能目录的 CLI */
export async function agentTargets(): Promise<AgentTarget[]> {
  const settings = await getSettings()
  const defs = CLIS.filter((d) => cliSettings(settings, d.id).enabled && installDirOf(d))
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    color: d.color,
    dir: installDirOf(d),
    path: expandHome(installDirOf(d)).replaceAll('\\', '/'),
    // 共读：同一个目录还有哪些 Agent 会读（不只看启用的，没启用的 CLI 在终端里照样会读）
    readers: skillDirReaders(CLIS, installDirOf(d)).filter((x) => x !== d.id),
  }))
}

const skillText = (e: Entry) => e.files.get('SKILL.md')?.toString('utf8') ?? ''

export const portabilityOfEntry = (e: Entry): PortabilityInfo => portabilityOf(skillText(e))

/** 装出去的那一份：「面板增强」的在 SKILL.md 开头加「不在面板里时」的说明，其余原样 */
export function agentCopy(e: Entry): Map<string, Buffer> {
  const p = portabilityOfEntry(e)
  if (p.level !== 'enhanced') return e.files
  const out = new Map(e.files)
  out.set('SKILL.md', Buffer.from(withOutsideNote(skillText(e), p.tools), 'utf8'))
  return out
}

async function writeTree(dir: string, files: Map<string, Buffer>) {
  for (const [rel, buf] of files) {
    const file = path.join(dir, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buf)
    if (/\.(sh|py|cjs|mjs)$/.test(rel)) await chmod(file, 0o755).catch(() => {})
  }
}

const dirHash = async (dir: string) => (existsSync(path.join(dir, 'SKILL.md')) ? treeHash(await readTree(dir)) : '')

/** 一份装出去的副本现在的状态 */
async function stateOf(rec: Install | undefined, dir: string, latest: string): Promise<AgentInstallState> {
  const cur = await dirHash(dir)
  if (!cur) return 'missing'
  if (!rec) return cur === latest ? 'same' : 'foreign'
  if (cur !== rec.hash) return 'changed'
  return cur === latest ? 'same' : 'old'
}

/** 一个技能在各个 Agent 里装没装（详情页「装到 Agent」那一行和安装弹窗用） */
export async function agentSkillRows(name: string): Promise<AgentSkillRow[]> {
  checkName(name)
  const e = (await entries()).find((x) => x.name === name)
  if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name }))
  const latest = treeHash(agentCopy(e))
  const recs = await load()
  const out: AgentSkillRow[] = []
  for (const a of await agentTargets()) {
    const dir = path.join(expandHome(a.dir), name)
    const rec = recs.find((r) => r.skill === name && r.agent === a.id)
    out.push({ agent: a.id, path: dir.replaceAll('\\', '/'), state: await stateOf(rec, dir, latest) })
  }
  return out
}

/** 每个技能装到了哪些 Agent（左栏行尾的颜色点）：只看账上的 */
export async function installedAgents(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  for (const r of await load()) {
    if (!existsSync(path.join(r.dir, 'SKILL.md'))) continue
    ;(out[r.skill] ??= []).push(r.agent)
  }
  return out
}

/**
 * 装到一个 Agent（已有的也走这里：更新就是重装）。目录里已有的不是这一版（别人放的、你改过的、旧版）先挪进回收站，
 * 30 天内能找回来。「只能在面板用」的要 force（用户在弹窗里勾了「仍要安装」）
 */
export async function installToAgent(a: { skill: string; agent: string; force?: boolean }) {
  checkName(a.skill)
  const e = (await entries()).find((x) => x.name === a.skill)
  if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name: a.skill }))
  const p = portabilityOfEntry(e)
  if (p.level === 'panel-only' && !a.force)
    throw new Error(t('「{name}」只能在面板里用，确认仍要安装再装', { name: a.skill }))
  const dir = path.join(agentSkillRoot(a.agent), a.skill)
  const copy = agentCopy(e)
  const hash = treeHash(copy)
  const cur = await dirHash(dir)
  if (cur && cur !== hash) await moveToTrash(dir, 'agent-skills')
  else if (existsSync(dir) && !cur) await rm(dir, { recursive: true, force: true })
  if (cur !== hash) await writeTree(dir, copy)
  await record({ skill: a.skill, agent: a.agent, dir, source: e.plugin ? `plugin:${e.plugin}` : 'bundled', hash })
  log.info('skills', `技能装到 Agent：${a.skill} → ${a.agent}`, { dir })
  return { dir: dir.replaceAll('\\', '/') }
}

async function record(r: Omit<Install, 'at'>) {
  const rest = (await load()).filter((x) => !(x.skill === r.skill && x.agent === r.agent))
  await save([...rest, { ...r, at: new Date().toISOString() }])
}

/** 从一个 Agent 卸载：只认账上的；挪进回收站，不直接删（改过的内容也能找回） */
export async function uninstallFromAgent(a: { skill: string; agent: string }) {
  const list = await load()
  const rec = list.find((x) => x.skill === a.skill && x.agent === a.agent)
  if (!rec) throw new Error(t('「{name}」不是面板装到这个 Agent 的，面板不动它', { name: a.skill }))
  if (existsSync(rec.dir)) await moveToTrash(rec.dir, 'agent-skills')
  await save(list.filter((x) => x !== rec))
  log.info('skills', `从 Agent 卸载技能：${a.skill} ← ${a.agent}`)
}

/**
 * 账上的副本跟上新版（用户定 2026-12-06：没改过的自动更新，改过的只在页面上标出来）。
 * 技能已经没有了（插件关掉或卸载）：「只能在面板用」且没改过的一起卸掉（留着只会让 Agent 调不存在的工具），其余留着。
 * 启动时和插件变动后调；返回更新了的和卸掉了的
 */
export async function refreshAgentInstalls() {
  const all = await entries()
  const updated: string[] = []
  const removed: string[] = []
  for (const r of [...(await load())]) {
    const cur = await dirHash(r.dir)
    if (!cur) {
      // 用户自己删了：账也删掉
      await save((await load()).filter((x) => x !== r))
      continue
    }
    if (cur !== r.hash) continue
    const e = all.find((x) => x.name === r.skill)
    if (!e) {
      if (portabilityOf(await readFile(path.join(r.dir, 'SKILL.md'), 'utf8').catch(() => '')).level !== 'panel-only')
        continue
      await uninstallFromAgent(r)
      removed.push(`${r.skill}@${r.agent}`)
      continue
    }
    const copy = agentCopy(e)
    const hash = treeHash(copy)
    if (hash === cur) continue
    await rm(r.dir, { recursive: true, force: true })
    await writeTree(r.dir, copy)
    await record({ ...r, hash })
    updated.push(`${r.skill}@${r.agent}`)
  }
  if (updated.length || removed.length) log.info('skills', '装到 Agent 的技能跟上了新版', { updated, removed })
  return { updated, removed }
}

/** 插件按自己的目录装（旧接口，server/skills/cli-install.ts 转过来）：照样记账 */
export async function recordManualInstall(skill: string, agent: string, dir: string) {
  await record({ skill, agent, dir, source: 'manual', hash: await dirHash(dir) })
}

/** 账上有没有这一份（迁移扫描用：账上的是用户装的，不当成面板以前乱放的） */
export async function isRecorded(dir: string) {
  const d = path.resolve(dir)
  return (await load()).some((r) => path.resolve(r.dir) === d)
}

/** 把一份已在 Agent 目录里的副本记到账上（迁移时「你自己装到 Agent 的」） */
export async function adoptInstall(skill: string, agent: string, dir: string) {
  const e = (await entries()).find((x) => x.name === skill)
  await record({ skill, agent, dir, source: e?.plugin ? `plugin:${e.plugin}` : 'bundled', hash: await dirHash(dir) })
}
