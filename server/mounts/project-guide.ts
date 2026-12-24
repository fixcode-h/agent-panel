/**
 * 项目 AGENTS.md 里的那一段指路（ADR 0115，写法在 shared/mounts/guide-block.ts）：用户在项目「能力」页点了才写。
 * 这份文件是用户的、会提交给整个组：先整份读通，读不通、还留着合并冲突的不写；P4 里的先签出；只动自己标记的那一段
 */
import path from 'node:path'
import { CLIS, type CliDefinition } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { cutGuide, guideState, guideText, hasConflict, importsDoc, putGuide } from '../../shared/mounts/guide-block.ts'
import type { ProjectGuide } from '../../shared/mounts/project-guide.ts'
import { SHARED_DOC } from '../../shared/docs.ts'
import { realOf } from '../disk/real-path.ts'
import { projectOf, undroppedText, untrackedText, writeTracked } from '../project-data/index.ts'
import { enqueueWrite } from '../projects/lessons.ts'
import { removeTracked } from '../vcs/tracked-files.ts'
import { readRaw } from './edit/read.ts'
import { guideFacts } from './guide-facts.ts'
import { fileError } from './pointers/messages.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

/** 项目目录和要写的文件 */
async function placeOf(projectId: string): Promise<{ root: string; file: string }> {
  const p = await projectOf(projectId)
  if (!p) throw new Error(t('没有这个项目：{id}', { id: projectId }))
  const root = p.path?.trim()
  if (!root) throw new Error(t('这个项目没有目录，写不了 AGENTS.md'))
  return { root, file: path.join(root, SHARED_DOC) }
}

async function load(file: string): Promise<string | undefined> {
  try {
    return await readRaw(file)
  } catch (e) {
    throw fileError(slash(file), e)
  }
}

const readOr = async (file: string) => (await readRaw(file).catch(() => undefined)) ?? ''

/** 读得到 AGENTS.md 吗：自己的说明文件不叫这个名字、又没有把它并进来的，写在这里它看不见 */
async function missesDoc(def: CliDefinition, root: string): Promise<string | undefined> {
  const doc = path.join(root, SHARED_DOC)
  if (!def.docs.includes(SHARED_DOC)) {
    if (!def.globalDocImport) return undefined
    const real = await realOf(doc)
    for (const rel of def.docs) {
      const file = path.join(root, rel)
      const text = await readOr(file)
      // 软链接到同一份的也算读得到
      if (text && (await realOf(file)) === real) return undefined
      if (importsDoc(text, def.globalDocImport, slash(path.relative(path.dirname(file), doc)))) return undefined
    }
    return t('{cli} 不读 AGENTS.md，这一段它看不到：在项目的 {doc} 里加一行 {line}', {
      cli: def.name,
      doc: def.docs[0],
      line: def.globalDocImport.replace('{path}', () => SHARED_DOC),
    })
  }
  // 同目录有顶替它的文件（Codex 的 AGENTS.override.md，名字和全局那份一样）时整份不读
  const over = def.globalDocOverride && path.posix.basename(def.globalDocOverride)
  if (!over || !def.docs.includes(over) || !(await readOr(path.join(root, over))).trim()) return undefined
  return t('项目里有 {over}，{cli} 只读那一份，这一段它看不到', { over, cli: def.name })
}

/** 提醒的话：标记坏了的、读不到的，一行一句 */
async function notesOf(root: string, broken: boolean): Promise<string | undefined> {
  const out = broken
    ? [t('这一段的标记被改坏了（少了一头，或者不止一段），面板认不准哪些是自己写的：先手动删掉它')]
    : []
  for (const def of CLIS) {
    if (!def.mount) continue
    const miss = await missesDoc(def, root)
    if (miss) out.push(miss)
  }
  return out.length ? out.join('\n') : undefined
}

export async function projectGuide(projectId: string): Promise<ProjectGuide> {
  const { root, file } = await placeOf(projectId)
  const text = guideText(await guideFacts(root))
  const state = guideState((await load(file)) ?? '', text)
  const broken = state === 'broken'
  const note = await notesOf(root, broken)
  return {
    projectId,
    file: slash(file),
    state: broken ? 'changed' : state,
    text,
    ...(note && { note }),
    ...(broken && { broken }),
  }
}

/** 写上（已经写着的换成新的）或撤掉。改过的要 force：用户看过提示、点了确认 */
export async function setProjectGuide(
  projectId: string,
  on: boolean,
  o: { force?: boolean } = {},
): Promise<ProjectGuide> {
  const { root, file } = await placeOf(projectId)
  const body = guideText(await guideFacts(root))
  if (on && !body) throw new Error(t('这个项目里没有要指路的：不是 UE 项目，没有 Lua，也不归 P4 管'))
  const untracked = await enqueueWrite(file, () => change(file, on, { body, force: !!o.force }))
  return { ...(await projectGuide(projectId)), ...(untracked && { untracked }) }
}

/** 返回没记进 P4 时要给用户看的一句 */
async function change(file: string, on: boolean, o: { body: string; force: boolean }): Promise<string> {
  const text = await load(file)
  const state = guideState(text ?? '', o.body)
  if (state === (on ? 'ours' : 'none')) return ''
  const at = slash(file)
  if (hasConflict(text ?? ''))
    throw new Error(t('{file} 里还有没解决的合并冲突：先解决了再来，免得这一段在冲突里丢掉', { file: at }))
  if (state === 'broken')
    throw new Error(
      t('{file} 里这一段的标记被改坏了，面板认不准哪些是自己写的：先手动删掉「agent-panel:tools」那一段', { file: at }),
    )
  if (state === 'changed' && !o.force) throw new Error(t('{file} 里这一段被改过，确认后再继续', { file: at }))
  if (on) return untrackedText(await writeTracked(file, putGuide(text, o.body)!))
  const next = cutGuide(text!)!.text
  return next === undefined ? undroppedText(await removeTracked(file)) : untrackedText(await writeTracked(file, next))
}
