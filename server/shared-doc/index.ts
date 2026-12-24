/**
 * 给面板外 Agent 的通用约定（ADR 0108、0113）：正文存在 config/shared-doc.json，用户没改过时用内置的。
 * 挂载目录里每个 Agent 的 AGENTS.md 都从这里取正文（server/mounts/dir/doc.ts）。
 *
 * 数据目录 shared/AGENTS.md 是旧挂法指向的那一份：通用约定 + 技能目录（写技能现在的真实路径，不复制）。
 * 还挂着旧挂法的、以前自己把别的 Agent 指到它的都还在读，所以留着的就继续更新；从没有过的不再新建
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { composeSharedDoc } from '../../shared/shared-doc/compose.ts'
import { sharedRulesTemplate } from '../../shared/shared-doc/rules.ts'
import {
  SharedDocConfig,
  type SharedDocSave,
  type SharedDocSkill,
  type SharedDocState,
} from '../../shared/shared-doc/schema.ts'
import { sharedSkillRow } from '../../shared/shared-doc/skill-row.ts'
import { entries } from '../bundled-skills.ts'
import { isProjectSkill, panelSkillStore } from '../skills/config.ts'
import { panelGlobalSkills } from '../skills/run-skills.ts'
import { dataPath, readJson, writeJsonAtomic } from '../store.ts'

const FILE = dataPath('config/shared-doc.json')
const slash = (p: string) => p.replaceAll('\\', '/')

export const sharedDocPath = () => slash(dataPath('shared/AGENTS.md'))

async function loadConfig(): Promise<SharedDocConfig> {
  const p = SharedDocConfig.safeParse((await readJson(FILE)) ?? {})
  return p.success ? p.data : SharedDocConfig.parse({})
}

/** 技能目录的各行；off 是不列的技能名 */
export async function skillCatalog(off: ReadonlySet<string>): Promise<SharedDocSkill[]> {
  const rows = new Map<string, SharedDocSkill>()
  // 用户自己的全局技能排在前面：和每轮的技能目录一样，同名时盖过自带的
  for (const name of await panelGlobalSkills()) {
    const dir = path.join(panelSkillStore(), name)
    const md = await readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '')
    if (md) rows.set(name, sharedSkillRow({ name, source: 'mine', dir, md }, off))
  }
  for (const e of await entries()) {
    // 设成「按项目」的技能只给打开了它的项目，不对外
    if (rows.has(e.name) || isProjectSkill(e.name)) continue
    const md = e.files.get('SKILL.md')?.toString('utf8') ?? ''
    rows.set(e.name, sharedSkillRow({ name: e.name, source: e.plugin ? 'plugin' : 'builtin', dir: e.dir, md }, off))
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 通用约定的正文：用户改过的，没改过就是内置的 */
export const sharedRulesBody = async () => (await loadConfig()).body ?? sharedRulesTemplate()

export async function sharedDocState(): Promise<SharedDocState> {
  const config = await loadConfig()
  const template = sharedRulesTemplate()
  const body = config.body ?? template
  const skills = await skillCatalog(new Set(config.skillsOff))
  return {
    path: sharedDocPath(),
    body,
    template,
    custom: config.body !== undefined,
    skills,
    content: composeSharedDoc(
      body,
      skills.filter((s) => s.listed),
    ),
  }
}

/** 把旧挂法指向的那份写成最新的；内容没变不写（挂载了的 Agent 可能正在读） */
export async function writeSharedDoc(): Promise<SharedDocState> {
  const state = await sharedDocState()
  const now = await readFile(state.path, 'utf8').catch(() => undefined)
  if (now !== state.content) {
    await mkdir(path.dirname(state.path), { recursive: true })
    await writeFile(state.path, state.content, 'utf8')
  }
  return state
}

/** 旧挂法指向的那份还在不在 */
export const hasSharedDoc = () => existsSync(sharedDocPath())

/** 只存正文；挂着的 Agent 跟着换由调用方触发（server/mounts 的 refreshMounts） */
export async function saveSharedDoc(input: SharedDocSave): Promise<SharedDocState> {
  const config = await loadConfig()
  if (input.body === null) delete config.body
  else if (input.body !== undefined) config.body = input.body
  await writeJsonAtomic(FILE, config)
  return sharedDocState()
}
