/**
 * 把面板的技能（自带的、开着的插件带的）装到某个 Agent 自己的技能目录（ADR 0100）。
 *
 * 面板里的对话不用装：技能原地读随包的那份，每轮按会话交给 CLI（server/skills/run-skills.ts）。
 * 这里只给用户点了「安装到 Agent」的情况：在面板外直接用这个 CLI 时也能读到。只手动装（ADR 0104，用户 2026-12-16）：
 * 装出去之后那份归用户，面板不自动更新、不自动卸载；「只能在面板用」的不给装。装出去的每一份记一笔账
 * （config/agent-installs.json：装到哪、装进去时的指纹），页面上能看出「最新 / 旧版 / 你改过」，用户点了才更新、卸载；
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
import type { PortabilityInfo } from '../../shared/skills/portability.ts'
import type { AgentInstallState, AgentSkillRow, AgentTarget } from '../../shared/skills/agent-install.ts'
import { entries, readTree, type Entry } from '../bundled-skills.ts'
import { expandHome } from '../cli/extras.ts'
import { noteOutside, outsideScope } from '../cli/outside.ts'
import { log } from '../log.ts'
import { mountedSkillDir } from '../mounts/mounted.ts'
import { getSettings } from '../settings.ts'
import { dataPath, onReset, writeJsonAtomic } from '../store.ts'
import { treeHash } from './installed-record.ts'
import { outsideCopy, portabilityOfFiles } from './outside-copy.ts'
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

/** 数据整份换掉（导入、还原备份）后丢掉缓存；测试换数据目录后也用它 */
export function resetAgentInstallCache() {
  cache = null
}
onReset(resetAgentInstallCache)

const SKILL_NAME = /^[A-Za-z0-9][\w.-]*$/
const checkName = (name: string) => {
  if (!SKILL_NAME.test(name)) throw new Error(t('技能名不对：{name}', { name }))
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

export const portabilityOfEntry = (e: Entry): PortabilityInfo => portabilityOfFiles(e.files)

/** 装出去的那一份：不带面板补充，和挂载目录里的同一份（./outside-copy.ts） */
export const agentCopy = (e: Entry): Map<string, Buffer> => outsideCopy(e.files)

async function writeTree(dir: string, files: Map<string, Buffer>) {
  for (const [rel, buf] of files) {
    const file = path.join(dir, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buf)
    if (/\.(sh|py|cjs|mjs)$/.test(rel)) await chmod(file, 0o755).catch(() => {})
  }
}

/** 一个技能目录现在的指纹；目录不在、或者里面没有 SKILL.md 是空串 */
export const dirHash = async (dir: string) =>
  existsSync(path.join(dir, 'SKILL.md')) ? treeHash(await readTree(dir)) : ''

/** 一份装出去的副本现在的状态 */
async function stateOf(rec: Install | undefined, dir: string, latest: string): Promise<AgentInstallState> {
  const cur = await dirHash(dir)
  if (!cur) return 'missing'
  if (!rec) return cur === latest ? 'same' : 'foreign'
  if (cur !== rec.hash) return 'changed'
  return cur === latest ? 'same' : 'old'
}

/**
 * 一个技能在各个 Agent 里装没装（详情页「装到 Agent」那一行和安装弹窗用）。
 * 装过以后停用了、删掉了的 Agent 也列：副本还在它的目录里，不列就没处卸载（左栏的颜色点一直在，详情却写没装到任何 Agent）
 */
export async function agentSkillRows(name: string): Promise<AgentSkillRow[]> {
  checkName(name)
  const e = (await entries()).find((x) => x.name === name)
  if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name }))
  const latest = treeHash(agentCopy(e))
  const recs = await load()
  const targets = await agentTargets()
  const row = async (agent: string, dir: string, rec: Install | undefined): Promise<AgentSkillRow> => {
    // 挂载已经带过去了：不看它自己目录里有没有，账上有的照样能在这里卸载
    const mounted = await mountedSkillDir(agent, name)
    return {
      agent,
      path: mounted ?? dir.replaceAll('\\', '/'),
      state: mounted ? 'mounted' : await stateOf(rec, dir, latest),
      recorded: !!rec,
    }
  }
  const out: AgentSkillRow[] = []
  for (const a of targets) {
    const rec = recs.find((r) => r.skill === name && r.agent === a.id)
    out.push(await row(a.id, path.join(expandHome(a.dir), name), rec))
  }
  for (const r of recs)
    if (r.skill === name && !targets.some((a) => a.id === r.agent))
      out.push({ ...(await row(r.agent, r.dir, r)), off: true })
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
 * 30 天内能找回来。「只能在面板用」的不给装：离开面板它调的工具都不存在，装出去只会让面板外的 Agent 出错。
 * 挂载已经带过去的也不给装：两份一样的会在它的技能列表里出现两条
 */
export async function installToAgent(a: { skill: string; agent: string }) {
  checkName(a.skill)
  const e = (await entries()).find((x) => x.name === a.skill)
  if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name: a.skill }))
  const p = portabilityOfEntry(e)
  if (p.level === 'needs-tools') throw new Error(t('「{name}」只能在面板里用，不能装到 Agent', { name: a.skill }))
  const dir = path.join(agentSkillRoot(a.agent), a.skill)
  if (await mountedSkillDir(a.agent, a.skill))
    throw new Error(
      t('{cli} 已经挂载了「{name}」，不用再装：要改去「挂载到 Agent」', { cli: getCli(a.agent)!.name, name: a.skill }),
    )
  const copy = agentCopy(e)
  const hash = treeHash(copy)
  // 往 Agent 自己的目录写：记在「安装到 Agent」这一种外写名下（ADR 0104）
  await outsideScope(a.agent, 'skill-install', async () => {
    await noteOutside(dir)
    const cur = await dirHash(dir)
    if (cur && cur !== hash) await moveToTrash(dir, 'agent-skills')
    else if (existsSync(dir) && !cur) await rm(dir, { recursive: true, force: true })
    if (cur !== hash) await writeTree(dir, copy)
  })
  await record({ skill: a.skill, agent: a.agent, dir, source: e.plugin ? `plugin:${e.plugin}` : 'bundled', hash })
  log.info('skills', `技能装到 Agent：${a.skill} → ${a.agent}`, { dir })
  return { dir: dir.replaceAll('\\', '/') }
}

async function record(r: Omit<Install, 'at'>) {
  const rest = (await load()).filter((x) => !(x.skill === r.skill && x.agent === r.agent))
  await save([...rest, { ...r, at: new Date().toISOString() }])
}

/** 账上现在的全部（换掉下线的技能时逐条看，server/skills/retired-installs.ts） */
export const recordedInstalls = async (): Promise<readonly Install[]> => [...(await load())]

/** 只去掉账、不动目录：那一份以后面板不再管 */
export async function forgetInstall(a: { skill: string; agent: string }) {
  await save((await load()).filter((x) => !(x.skill === a.skill && x.agent === a.agent)))
}

/** 从一个 Agent 卸载：只认账上的；挪进回收站，不直接删（改过的内容也能找回） */
export async function uninstallFromAgent(a: { skill: string; agent: string }) {
  const list = await load()
  const rec = list.find((x) => x.skill === a.skill && x.agent === a.agent)
  if (!rec) throw new Error(t('「{name}」不是面板装到这个 Agent 的，面板不动它', { name: a.skill }))
  if (existsSync(rec.dir)) {
    // 这个 CLI 已经不在了（删掉的自定义 CLI）：没有定义可查，照样让用户把装出去的那份收回来
    if (!getCli(rec.agent)) await moveToTrash(rec.dir, 'agent-skills')
    else
      await outsideScope(rec.agent, 'skill-install', async () => {
        await noteOutside(rec.dir)
        await moveToTrash(rec.dir, 'agent-skills')
      })
  }
  await save(list.filter((x) => x !== rec))
  log.info('skills', `从 Agent 卸载技能：${a.skill} ← ${a.agent}`)
}

/**
 * 对一遍账：用户自己把目录删了的，账也删掉。别的都不动——装出去的副本归用户，面板不自动更新也不自动卸载
 * （ADR 0104；以前这里会把没改过的换成新版、插件关掉时卸掉「只能在面板用」的）。启动时和插件变动后调
 */
export async function reconcileAgentInstalls() {
  const list = await load()
  const kept = list.filter((r) => existsSync(path.join(r.dir, 'SKILL.md')))
  if (kept.length !== list.length) await save(kept)
  return { dropped: list.length - kept.length }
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

/**
 * 别处来的一份账（备份里的）里，和这台电脑上现在的样子对得上的那几条：就在这个 Agent 的技能目录里、整棵树和记的指纹一样。
 * 换了空的数据目录再导入自己的备份时用（server/backup/machine-files.ts）；改过的、目录不对的不认——
 * 卸载是按账上写的目录整个挪走，备份里写什么就信什么会动到别的东西
 */
export async function installsStillHere(raw: unknown): Promise<Install[]> {
  const out: Install[] = []
  for (const value of Array.isArray(raw) ? raw : []) {
    const { success, data: rec } = Install.safeParse(value)
    if (!success || !SKILL_NAME.test(rec.skill)) continue
    const def = getCli(rec.agent)
    const root = def && installDirOf(def)
    if (!root || path.resolve(rec.dir) !== path.resolve(expandHome(root), rec.skill)) continue
    if (rec.hash && (await dirHash(rec.dir)) === rec.hash) out.push(rec)
  }
  return out
}
