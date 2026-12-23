/**
 * 版本管理外的文件：Agent 第一次改之前存一份基线，评审交接按基线出差异（GameTest 碰杯复盘 O14 ②）。
 *
 * 为什么要：测试场景、项目文档常放在版本管理外（项目外层的 ProjectDoc 不是 git、也不进 P4），
 * 评审拿到「没有改动，与 have 版本比没有差异」，核对不了「重构没降低严格度」。面板在工具前钩子里给要改的文件拍一份
 * （内置钩子 baseline-outside-vcs，server/hooks/dispatch.ts），之后评审的差异把这些文件和基线比的结果一起带上。
 *
 * 哪些算版本管理外：项目目录之外的文件（项目外的文档根），项目本身没有版本管理时项目里的文件也算；
 * P4 项目里不在库里的已有文件由 P4 自动签出钩子顺手交给这里（server/hooks/p4-open.ts）。
 * 同一个对话里同一个文件只拍第一次（要的是「改之前」）；内容按哈希存在对话目录（和补排查的快照同一处）。
 * 只用来出差异，不拿来还原文件。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { lineDiffText } from '../../shared/review/semantic.ts'
import { TASK_FILES_DIR } from '../store.ts'
import { ABSENT, keep, load } from '../tasks/bug-cleanup.ts'

/** 绝对路径（/ 分隔）→ 内容哈希，改之前不存在时是 ABSENT */
type Index = Record<string, string>

/** 超过这么大的不拍（日志、二进制资源）：评审读不了，拍了只占地方 */
const MAX_BYTES = 1024 * 1024
/** 一个对话最多拍这么多个文件 */
const MAX_FILES = 500
/** 交给评审的基线差异最多这么多字，再长写文件只给路径 */
export const BASELINE_DIFF_MAX = 40_000

const indexFile = (taskId: string) => path.join(TASK_FILES_DIR, taskId, 'baseline.json')
const norm = (p: string) => path.resolve(p).replace(/\\/g, '/')

async function readIndex(taskId: string): Promise<Index> {
  try {
    const v = JSON.parse(await readFile(indexFile(taskId), 'utf8')) as unknown
    return v && typeof v === 'object' ? (v as Index) : {}
  } catch {
    return {}
  }
}

async function writeIndex(taskId: string, v: Index) {
  const f = indexFile(taskId)
  await mkdir(path.dirname(f), { recursive: true })
  await writeFile(f, JSON.stringify(v))
}

/**
 * 要改的这些文件（绝对或相对 cwd）里哪些算版本管理外：项目目录外的、项目没有版本管理时全部；
 * 面板自己的临时目录（项目的 .tmp/、系统临时目录）不算
 */
export function outsideVcs(files: string[], o: { cwd: string; projectPath: string; projectHasVcs: boolean }) {
  const root = o.projectPath ? path.resolve(o.projectPath) : ''
  const tmp = path.resolve(os.tmpdir())
  const inDir = (dir: string, abs: string) => {
    const r = path.relative(dir, abs)
    return !r.startsWith('..') && !path.isAbsolute(r)
  }
  const out: string[] = []
  for (const f of files) {
    if (!f) continue
    const abs = path.resolve(o.cwd, f)
    if (inDir(tmp, abs)) continue
    if (root && inDir(root, abs)) {
      if (o.projectHasVcs) continue
      if (/^\.tmp([\\/]|$)/.test(path.relative(root, abs))) continue
    }
    out.push(abs)
  }
  return [...new Set(out)]
}

/** 拍基线：已经拍过的不再拍；不存在的记「改之前没有」；太大、二进制的跳过 */
export async function saveBaseline(taskId: string, files: string[]) {
  if (!taskId || !files.length) return
  const index = await readIndex(taskId)
  let changed = false
  for (const f of files) {
    const key = norm(f)
    if (key in index || Object.keys(index).length >= MAX_FILES) continue
    const st = await stat(key).catch(() => null)
    if (!st) {
      index[key] = ABSENT
      changed = true
      continue
    }
    if (!st.isFile() || st.size > MAX_BYTES) continue
    const buf = await readFile(key).catch(() => null)
    if (!buf || buf.includes(0)) continue
    index[key] = await keep(taskId, buf.toString('utf8'))
    changed = true
  }
  if (changed) await writeIndex(taskId, index)
}

/**
 * 拍过基线的文件现在和基线比：stat 一行一个「路径 | +N -M」，diff 是逐行差异（unified 的样子）。
 * files 给了时只比这几个（相对 cwd 或绝对路径）；没有变化的不列。一个都没变时返回 null
 */
export async function baselineDiff(
  taskId: string,
  cwd: string,
  files?: string[],
  /** 这几个不要（已经在版本管理或留底的那份里了） */
  skip: (abs: string) => boolean = () => false,
) {
  const index = await readIndex(taskId)
  const pick = files?.length ? new Set(files.map((f) => norm(path.resolve(cwd, f)))) : null
  const stats: string[] = []
  const parts: string[] = []
  for (const [file, h] of Object.entries(index)) {
    if ((pick && !pick.has(file)) || skip(file)) continue
    const before = await load(taskId, h)
    if (before === undefined) continue
    const now = await readFile(file, 'utf8').catch(() => undefined)
    if (now === undefined && h === ABSENT) continue
    const text = now === undefined ? lineDiffText(before, '') : lineDiffText(before, now)
    if (!text) continue
    const add = text.split('\n').filter((l) => l.startsWith('+')).length
    const del = text.split('\n').filter((l) => l.startsWith('-')).length
    const shown = shortPath(file, cwd)
    const what = h === ABSENT ? '（新建）' : now === undefined ? '（已删除）' : ''
    stats.push(`${shown}${what} | +${add} -${del}`)
    parts.push(`--- ${shown}（第一次改之前）\n+++ ${shown}（现在）\n${text}`)
  }
  if (!stats.length) return null
  return { stat: stats.join('\n'), diff: parts.join('\n\n') }
}

/** 在 cwd 里的写相对路径，外面的写绝对路径（项目外的文档根） */
function shortPath(abs: string, cwd: string) {
  const r = path.relative(cwd, abs).replace(/\\/g, '/')
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : abs
}

/** covers 里的（all 是项目里全部）不用再列：留底那份给了，复看时还分得清是哪一轮改的 */
function coveredBy(cwd: string, covers: 'all' | string[] | undefined) {
  if (!covers) return undefined
  const root = `${norm(cwd)}/`
  const has = covers === 'all' ? undefined : new Set(covers.map((f) => norm(path.resolve(cwd, f))))
  return (abs: string) => (has ? has.has(abs) : abs.startsWith(root))
}

/**
 * 评审的差异补上版本管理外的文件（real-turn.ts 的 reviewDiff 包一层）：版本管理那份照旧，
 * 基线差异接在后面；版本管理没有差异（或项目没有版本管理）时只有基线这一份也照样交给评审
 */
export function withBaselineDiff<
  T extends {
    snapshot: string
    stat: string
    diff: string
    file?: string
    semantic?: string
    covers?: 'all' | string[]
  },
>(taskId: string, cwd: string, inner?: (since?: string, files?: string[], base?: string) => Promise<T | null>) {
  return async (
    since?: string,
    files?: string[],
    base?: string,
  ): Promise<T | { snapshot: string; stat: string; diff: string } | null> => {
    const d = inner ? await inner(since, files, base) : null
    const b = await baselineDiff(taskId, cwd, files, coveredBy(cwd, d?.covers)).catch(() => null)
    if (!b) return d
    const note = '版本管理外的文件（和这个对话第一次改它之前比，不分轮次）'
    const diff =
      b.diff.length > BASELINE_DIFF_MAX ? `${b.diff.slice(0, BASELINE_DIFF_MAX)}\n…（太长，后面的没放进来）` : b.diff
    const stat = [d?.stat, `# ${note}\n${b.stat}`].filter(Boolean).join('\n')
    // 版本管理的差异太长已经写进文件时（diff 为空、有 file），基线差异单独成一节，不混进那份文件
    if (d?.file && !d.diff)
      return {
        ...d,
        stat,
        semantic: [d.semantic, `## ${note}\n\`\`\`diff\n${diff}\n\`\`\``].filter(Boolean).join('\n\n'),
      }
    return { ...(d ?? { snapshot: '' }), stat, diff: [d?.diff, `# ${note}\n${diff}`].filter(Boolean).join('\n\n') }
  }
}
