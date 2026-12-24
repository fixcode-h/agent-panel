/**
 * 面板自己启动 CLI 时，关掉挂载进去的那一份（ADR 0113）：约定、技能、工具面板每轮已经直接带上，
 * CLI 再从自己的配置里读一遍就是两套——技能清单列两次，模型走了外面那套工具就没有进度和图片卡片。
 * 只加启动参数和这一轮的设置，不碰用户的配置文件。MCP 条目不在这里关：和插件给面板外用的入口是同一种，
 * 见 server/mcp-library/plugin-entries.ts 的 pluginEntryOffArgs
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { CLIS, getCli, type CliDefinition } from '../../shared/clis.ts'
import { IN_PANEL_NOTE, LINKED_SKILLS_NOTE } from '../../shared/mounts/block.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'
import { log } from '../log.ts'
import { CACHE_DIR, writeTextAtomic } from '../store.ts'
import { mountOf } from './ledger.ts'
import { placePath } from './pointers/types.ts'

interface SettingsFile {
  path: string
  content: unknown
}

export interface PanelOff {
  /** 这一轮已经用同一个参数传了设置文件（钩子那份）时，要并进去的内容；没有就是空的 */
  beside(files: readonly { path: string }[]): SettingsFile[]
  /** 要加的参数；extraArgs 是这一轮已有的参数，设置已经并进其中一份时不再单独传 */
  args(extraArgs?: readonly string[]): Promise<string[]>
}

const NOTHING: PanelOff = { beside: () => [], args: async () => [] }

export async function panelOff(def: CliDefinition): Promise<PanelOff> {
  const m = def.mount && (await mountOf(def.id))
  if (m?.via !== 'native') return NOTHING
  const off = def.mount!.offSettings
  const skills = await offSkillArgs(def, m)
  if (!off) return { ...NOTHING, args: async () => skills }
  let merged = ''
  return {
    beside(files) {
      const f = files.find((x) => path.basename(x.path) === off.with)
      if (!f) return []
      merged = f.path
      return [{ path: f.path, content: off.content }]
    },
    async args(extraArgs = []) {
      // 钩子那份没写成时参数里也没有它：照样单独传
      if (merged && extraArgs.includes(merged)) return skills
      const file = await ownSettings(def.id, off.content)
      return file ? [...off.args.map((a) => a.replaceAll('{file}', () => file)), ...skills] : skills
    },
  }
}

/**
 * 没装钩子的调用（起标题、压缩、审查）单独传的那一份。内容不随对话变，放在固定位置，不用每次写、跑完删；
 * 不把 JSON 直接放进参数：Windows 上经 cmd 转发时引号会坏
 */
async function ownSettings(cli: string, content: unknown): Promise<string | undefined> {
  const file = path.join(CACHE_DIR, 'mount-off', `${cli}.json`)
  const text = `${JSON.stringify(content, null, 2)}\n`
  try {
    if ((await readFile(file, 'utf8').catch(() => '')) !== text) await writeTextAtomic(file, text)
    return file
  } catch (e) {
    // 写不成就不关：多一套技能还能用，传一个不存在的文件 CLI 会直接退出
    log.warn('mounts', '关掉挂载那份的设置没能写出来，这一轮会有两份技能', { cli, error: (e as Error).message })
    return undefined
  }
}

/** 技能链接挂进去的：按 CLI 定义的写法一个个关。路径用链接下面的：建不了链接、改成复制的那种只有这个位置 */
async function offSkillArgs(def: CliDefinition, m: AgentMount): Promise<string[]> {
  const spec = def.mount?.offSkills
  if (!spec) return []
  const items: string[] = []
  for (const w of m.writes) {
    if (w.kind !== 'link') continue
    const dirs = await readdir(w.target, { withFileTypes: true }).catch(() => [])
    for (const d of dirs) {
      if (!d.isDirectory()) continue
      const file = JSON.stringify(`${w.file}/${d.name}/SKILL.md`).slice(1, -1)
      items.push(spec.item.replaceAll('{path}', () => file))
    }
  }
  return items.length ? spec.args.map((a) => a.replaceAll('{items}', () => items.sort().join(','))) : []
}

/** 别的 Agent 的技能链接放在这个 CLI 也会读的目录里（Codex 的在 ~/.agents/skills，Pi、Command Code 也扫），而且现在挂着 */
async function seesOthersLink(def: CliDefinition): Promise<boolean> {
  const dirs = new Set(def.skills.user.map(placePath))
  for (const d of CLIS) {
    if (d.id === def.id || !d.mount?.pointers.some((p) => p.kind === 'skills-link' && dirs.has(placePath(p.dir))))
      continue
    if ((await mountOf(d.id))?.writes.some((w) => w.kind === 'link')) return true
  }
  return false
}

/** 关不掉、只能靠一句话叫它跳过的那部分（进系统提示词）；都关掉了、没挂载时为空 */
export async function mountNote(cli: Pick<CliDefinition, 'id'>): Promise<string> {
  const def = getCli(cli.id)
  if (!def) return ''
  const m = await mountOf(def.id)
  const notes: string[] = []
  // 新挂法里能用设置把约定整个关掉的不用说；旧挂法指着另一份文件，那条设置管不到
  const doc = m?.writes.some((w) => w.kind === 'doc') && !(m.via === 'native' && def.mount?.offSettings)
  if (doc) notes.push(IN_PANEL_NOTE)
  // 按参数关技能的只认 CLI 自己的；这两个 CLI 没有「只关这几个」的参数
  if (await seesOthersLink(def)) notes.push(LINKED_SKILLS_NOTE)
  return notes.join('\n')
}
