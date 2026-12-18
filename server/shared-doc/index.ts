/**
 * 面板目录里给面板外 Agent 读的 AGENTS.md（ADR 0108）：通用约定 + 技能索引，固定在数据目录 shared/AGENTS.md。
 * 用户把面板「挂载」到某个 Agent 时，那个 Agent 的全局说明里只写一段指到这里的指引，内容都在这个文件里。
 * 技能不复制：索引写技能现在的真实路径（随包的在安装目录、插件的在插件包、用户自己的在数据目录），
 * 安装目录的路径带版本号，所以启动、插件变动、保存设置后都重新生成一遍
 */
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
import { log } from '../log.ts'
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

async function skillRows(config: SharedDocConfig): Promise<SharedDocSkill[]> {
  const off = new Set(config.skillsOff)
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

export async function sharedDocState(): Promise<SharedDocState> {
  const config = await loadConfig()
  const template = sharedRulesTemplate()
  const body = config.body ?? template
  const skills = await skillRows(config)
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

/** 把文件写成最新的；内容没变不写（挂载了的 Agent 可能正在读） */
export async function writeSharedDoc(): Promise<SharedDocState> {
  const state = await sharedDocState()
  const now = await readFile(state.path, 'utf8').catch(() => undefined)
  if (now !== state.content) {
    await mkdir(path.dirname(state.path), { recursive: true })
    await writeFile(state.path, state.content, 'utf8')
  }
  return state
}

let running: Promise<unknown> = Promise.resolve() // 模块状态：运行时，几次触发排队写，不并发写同一个文件

/** 技能来源或设置变了之后重新生成：后台排队，失败只记日志 */
export function refreshSharedDoc() {
  running = running
    .then(() => writeSharedDoc())
    .catch((e) => log.warn('shared-doc', `生成面板目录的 AGENTS.md 失败：${(e as Error).message}`))
  return running
}

export async function saveSharedDoc(input: SharedDocSave): Promise<SharedDocState> {
  const config = await loadConfig()
  if (input.body === null) delete config.body
  else if (input.body !== undefined) config.body = input.body
  if (input.skillsOff) config.skillsOff = [...new Set(input.skillsOff)].sort()
  await writeJsonAtomic(FILE, config)
  return writeSharedDoc()
}
