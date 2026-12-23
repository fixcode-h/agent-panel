/**
 * 推技能时读正文（ADR 0083）：自带技能读随包的那份，插件技能读插件包里的文件，都是原地读。
 * 子文件只列名字和目录，正文里写了什么时候读哪个。
 *
 * 读过的放进派生缓存（ADR 0074），一分钟后重读：一个对话里同一技能只推一次，缓存只是省掉并发对话重复读盘
 */
import { t } from '../../shared/i18n.ts'
import { PANEL_FILE, withPanelPart } from '../../shared/skills/panel-part.ts'
import { skillBodyOf } from '../../shared/skills/push-text.ts'
import { entries, readTree } from '../bundled-skills.ts'
import { createMemo } from '../memo/index.ts'

export interface SkillBody {
  name: string
  /** 技能目录：子文件在它下面 */
  dir: string
  /** SKILL.md 去掉 frontmatter 的正文；有面板补充（panel.md）时接在前面，这份只给面板里的对话 */
  body: string
  /** SKILL.md、panel.md 以外的文件（相对技能目录） */
  files: string[]
}

async function fromDir(name: string, dir: string): Promise<SkillBody | null> {
  const tree = await readTree(dir)
  const md = tree.find(([rel]) => rel === 'SKILL.md')
  if (!md) return null
  const panel = tree.find(([rel]) => rel === PANEL_FILE)
  return {
    name,
    dir: dir.replaceAll('\\', '/'),
    body: skillBodyOf(withPanelPart(md[1].toString('utf8'), panel?.[1].toString('utf8'))),
    files: tree.map(([rel]) => rel).filter((rel) => rel !== 'SKILL.md' && rel !== PANEL_FILE),
  }
}

async function load(name: string): Promise<SkillBody | null> {
  const e = (await entries()).find((x) => x.name === name)
  return e ? fromDir(name, e.dir) : null
}

const bodies = createMemo<string, SkillBody | null>({
  name: 'skills.push-body',
  label: () => t('推给 Agent 的技能正文'),
  load,
  ttlMs: 60_000,
})

/** 这个技能的正文；不是面板认得的技能（自带的、开着的插件的）时为空 */
export const skillBody = (name: string) => bodies.get(name)
