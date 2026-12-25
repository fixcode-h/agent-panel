/**
 * 每轮只带角色自带的技能（ADR 0083）：角色点名的（含引入的角色、就地用的挂载能力）、用户设成「每个对话都带」的、
 * 项目能力里打开了的按项目技能，加上面板里用户自己的全局技能（ADR 0104 三期：它们以前放在 CLI 的用户目录、CLI 每次都读得到，
 * 现在归面板存，照旧每轮都在），放进数据目录 run-skills/<项目>/<CLI>/，再按 CLI 定义的 runSkills 交给 CLI（参数或协议请求）。
 * 其余技能（自带、插件、用户自己的）启动时不带，CLI 的技能列表里也没有，由面板按情境推正文（server/hooks/situational.ts）。
 * 以前 Claude Code 每轮连 ~/.agents/skills 整个带上、插件技能也每轮全带，弱模型看到一长串却一个不读；现在都不带了。
 * CLI 定义里没写 runSkills 的，改成在提示里列出这几个技能和路径（只列这一轮带的）。
 *
 * 每轮按这一轮要带的重建：关掉的技能下一轮就不在了。目录按要带的那组技能分开（角色不同、要带的不同就不共用），
 * 要带的一样的几个对话共用一份，先在旁边写好再换上，不会读到写了一半的技能
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { CliDefinition } from '../../shared/clis.ts'
import { frontField } from '../../shared/library.ts'
import { RETIRED_SKILLS } from '../../shared/skill-guide.ts'
import { alwaysSkillsNote, runSkillNames, runSkillsNote } from '../../shared/skills/activation.ts'
import { entries, legacySharedRoot, writeSkill } from '../bundled-skills.ts'
import { moveDir, retryBusy } from '../disk/busy-retry.ts'
import { log } from '../log.ts'
import { panelSkillStore, projectSkills, runSkillsRoot } from './config.ts'

export interface RunSkills {
  /** 这一轮带上的技能名 */
  names: string[]
  /** 加在启动参数后面的 */
  args: string[]
  /** 走协议的 CLI 开会话前发的请求（Codex 的 skills/extraRoots/set） */
  rpc?: { method: string; params: unknown }
  /** 补进角色设定的说明：CLI 不能按会话加载时的技能清单、每个对话都带的技能。只随设置变，不随用户这句话变 */
  note: string
  /** note 说的是哪几个技能（不带路径）：Codex 续接时按它看说明变没变，目录换了不算变 */
  noteOf: string
  /** 用户点名的技能放在哪：这一轮的消息里说，不进系统提示词（每句话点名的不一样，进了系统提示词缓存就整段重算） */
  named: { name: string; dir: string }[]
  /** 这一轮的技能目录（<名字>/SKILL.md 在它下面，/ 分隔）：角色设定里「要用的 Skill」写明在这里；没带技能为空 */
  dir: string
}

export const NO_SKILLS: RunSkills = { names: [], args: [], note: '', noteOf: '', named: [], dir: '' }

/** 一份放好的技能目录 */
interface PlacedDir {
  root: string
  dir: string
  skills: { name: string; description: string }[]
}

const HOLE = /\{(root|dir)\}/

/**
 * 把 {root}、{dir} 换成实际路径（字符串、数组、对象里的都换）。
 * 点名的技能单独一个目录，所以可能有两份：数组里带占位的那一项每份目录各来一个
 */
function fill(v: unknown, dirs: PlacedDir[]): unknown {
  const one = (x: string, d: PlacedDir) => x.replaceAll('{root}', d.root).replaceAll('{dir}', d.dir)
  if (typeof v === 'string') return dirs[0] ? one(v, dirs[0]) : v
  if (Array.isArray(v))
    return v.flatMap((x) => (typeof x === 'string' && HOLE.test(x) ? dirs.map((d) => one(x, d)) : [fill(x, dirs)]))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, dirs)]))
  return v
}

/**
 * 往 dir 里放一个技能，按这个顺序找：面板里用户自己的技能（同名时盖过自带的）→ 随包的自带技能、开着的插件带的（原地读，只读）→
 * ~/.agents/skills 里用户自己放的同名技能（角色点名了它，Claude Code 又不读那里）
 */
async function place(name: string, dir: string, bundled: Awaited<ReturnType<typeof entries>>) {
  const own = path.join(panelSkillStore(), name)
  if (existsSync(path.join(own, 'SKILL.md'))) {
    await cp(own, path.join(dir, name), { recursive: true, verbatimSymlinks: true })
    return frontField(await readFile(path.join(own, 'SKILL.md'), 'utf8'), 'description')
  }
  const e = bundled.find((x) => x.name === name)
  if (e) {
    await writeSkill(e, dir)
    return frontField(e.files.get('SKILL.md')!.toString('utf8'), 'description')
  }
  const legacy = path.join(legacySharedRoot(), name)
  if (!existsSync(path.join(legacy, 'SKILL.md'))) return null
  await cp(legacy, path.join(dir, name), { recursive: true, verbatimSymlinks: true })
  return frontField(await readFile(path.join(legacy, 'SKILL.md'), 'utf8'), 'description')
}

/**
 * 把写好的 staging 换成 root：先挪开旧的再改名，旧的删掉。同时开跑的另一个对话这时读到的是旧的或新的完整一份。
 * Windows 上刚写好的文件常被杀毒软件、索引服务短暂占着，改名会报 EPERM（2026-11-19 用户看到「技能这一轮没能带上」）：
 * 等一会儿重试，一直改不了就复制过去；实在换不上时把旧的挪回来，不留下一个没有技能目录、只剩 .old 的项目
 */
/**
 * 临时目录的后缀：同一个进程同一毫秒里并发派好几个子任务时，只用 pid + 时间会撞名，
 * 一个刚建的目录被另一个清掉、mkdir 报 EEXIST，子任务就没带上技能（2026-11-26 复盘 P1-5）
 */
const uniq = () => `${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`

/**
 * 面板放得进这一轮技能目录的技能名（place 找的那几处）：用来认用户话里点名的技能（shared/skill-guide.ts 的 namedSkills）。
 * ~/.agents/skills 里下线了的不算：多半是旧版面板放的副本，按接替它的技能走；面板里用户自己的技能叫这个名字的照算
 */
export async function placeableSkillNames(): Promise<string[]> {
  const all = [
    ...(await entries()).map((e) => e.name),
    ...(await skillsIn(panelSkillStore())),
    ...(await skillsIn(legacySharedRoot())).filter((n) => !RETIRED_SKILLS.has(n)),
  ]
  return [...new Set(all)]
}

/** root 下带 SKILL.md 的目录名 */
export async function skillsIn(root: string) {
  return (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && existsSync(path.join(root, d.name, 'SKILL.md')))
    .map((d) => d.name)
}

/** 面板里用户自己的全局技能：每轮都带（按项目的由项目能力开关管） */
export async function panelGlobalSkills(): Promise<string[]> {
  const project = projectSkills()
  return (await skillsIn(panelSkillStore())).filter((n) => !project.has(n))
}

async function swapIn(staging: string, root: string) {
  const old = `${root}.old-${uniq()}`
  let moved = false
  try {
    if (existsSync(root)) {
      await retryBusy(() => rename(root, old), 8)
      moved = true
    }
    await moveDir(staging, root)
  } catch (e) {
    // 同一个项目的另一个对话恰好同时换上了它的那份：用它的（要带的技能一样），自己这份丢掉
    if (!existsSync(root)) {
      if (moved) await rename(old, root).catch(() => {})
      throw e
    }
    await rm(staging, { recursive: true, force: true })
  }
  await rm(old, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}

/** 把这一组技能放进它们自己的目录（按这组技能的名字分）；一个都没放成返回 null */
async function placeAll(a: { def: Pick<CliDefinition, 'id' | 'runSkills'>; projectId: string }, want: string[]) {
  if (!want.length) return null
  // 按要带的这组技能分目录：同一个项目里不同角色的对话同时在跑时各用各的，不会把别人正在用的那份换掉
  const key = createHash('sha1').update(want.join('\n')).digest('hex').slice(0, 10)
  const root = runSkillsRoot(a.projectId, a.def.id, key)
  const dir = path.join(root, a.def.runSkills?.subdir ?? '')
  const staging = `${root}.next-${uniq()}`
  const stagingDir = path.join(staging, a.def.runSkills?.subdir ?? '')
  try {
    await rm(staging, { recursive: true, force: true })
    await mkdir(stagingDir, { recursive: true })
    const bundled = await entries()
    const skills: PlacedDir['skills'] = []
    for (const name of want) {
      const description = await place(name, stagingDir, bundled)
      if (description !== null) skills.push({ name, description })
    }
    await swapIn(staging, root)
    return skills.length ? { root, dir, skills } : null
  } catch (err) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    log.warn('skills', `准备这一轮的技能失败：${(err as Error).message}`)
    throw err
  }
}

const slashed = (dir: string) => dir.replaceAll('\\', '/')

export async function prepareRunSkills(a: {
  def: Pick<CliDefinition, 'id' | 'runSkills'>
  projectId: string
  opened: string[] | undefined
  roleSkills: string[]
  /** 用户设成「每个对话都带」的技能（设置「Agent 工具 → 技能」）：当成所有角色的自带技能 */
  always?: string[]
  /** 用户这一轮点名的技能（namedSkills）：角色没带的也放进来 */
  named?: string[]
}): Promise<RunSkills> {
  const always = (a.always ?? []).filter((n) => !a.roleSkills.includes(n))
  const named = (a.named ?? []).filter((n) => !a.roleSkills.includes(n) && !always.includes(n))
  const mine = await panelGlobalSkills()
  const want = runSkillNames(projectSkills(), a.opened, [...a.roleSkills, ...always, ...mine])
  const main = await placeAll(a, want)
  // 点名的另放一个目录：和上面的放一起的话，用户每点名一个新技能目录名就变，而角色设定里写着这个目录，
  // 系统提示词跟着变，Claude Code 的缓存整段重算、Codex 的角色段要重发
  const extra = await placeAll(
    a,
    named.filter((n) => !want.includes(n)),
  )
  const dirs = [main, extra].filter((d) => d !== null)
  if (!dirs.length) return NO_SKILLS
  const names = dirs.flatMap((d) => d.skills.map((x) => x.name))
  const dir = main ? slashed(main.dir) : ''
  const kept = always.filter((n) => names.includes(n))
  const spec = a.def.runSkills
  // 交给 CLI 的目录：会把技能列进系统提示词的 CLI 不交点名的那份，消息里写着路径，它自己去读
  const given = spec?.inSystemPrompt ? dirs.filter((d) => d === main) : dirs
  // CLI 不能按会话加载技能的：在提示里列出带了哪几个、在哪
  const list = spec || !main ? [] : main.skills
  return {
    names,
    args: spec ? given.flatMap((d) => spec.args.map((x) => fill(x, [d]) as string)) : [],
    ...(spec?.rpc && given.length && { rpc: fill(spec.rpc, given) as RunSkills['rpc'] }),
    note: [runSkillsNote(dir, list), alwaysSkillsNote(dir, kept)].filter(Boolean).join('\n\n'),
    noteOf: [...list.map((x) => `${x.name}：${x.description}`), ...kept].join('\n'),
    named: dirs.flatMap((d) =>
      d.skills.filter((x) => named.includes(x.name)).map((x) => ({ name: x.name, dir: slashed(d.dir) })),
    ),
    dir,
  }
}
