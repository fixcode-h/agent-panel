/**
 * 按留底撤销（ADR 0112）。规则和 git 快照那份 undoSpans（server/exec/git.ts）一样：只撤这几段自己的改动，
 * 之后用户、别的对话又改的地方保留；从后往前一步步撤，改到同一处的算冲突，有一个冲突就一个都不写。
 * 不同的是全程按字节：编码、换行、只读属性原样回去；P4 的签出状态跟着收拾（./p4-undo.ts）。
 * 没有留底的文件不动，列在 left 里告诉用户
 */
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import type { TreeSpan, UndoConflict } from '../../exec/git.ts'
import { merge3 } from '../../exec/merge3.ts'
import { utf16Of } from '../../exec/unified.ts'
import { log } from '../../log.ts'
import { markUndone, touchedByUndo } from './ledger.ts'
import { p4Undo, writable, type UndoFile } from './p4-undo.ts'
import { kept, loadSpans, snapBytes, type LoadedSpan } from './read.ts'
import { readSpans, type Manifest, type Snap, type Step } from './store.ts'

export type UndoResult =
  | {
      ok: true
      /** 撤完的文件，本来就已经是改之前那个样子的也算：「更改」清单照它去掉 */
      files: string[]
      /** 没有留底、没动的文件 */
      left?: string[]
      /** 文件写回去了，P4 那边没跟上的原因 */
      note?: string
      /** 撤完了，但用户同步过别人的新版本、还没 resolve 的：签出留着，提交前要先 resolve */
      resolve?: string[]
    }
  | { ok: false; conflicts: UndoConflict[] }

const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b))
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const lf = (b: Buffer) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
const crlf = (b: Buffer) => Buffer.from(b.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1')

/**
 * 在 cur 上撤掉 before → after 的改动；改到了同一处返回 null。
 * UTF-16 换成 UTF-8 再按行合（它的换行占两个字节）；之后有人把整个文件的换行换掉过（编辑器存盘时统一换行），
 * 统一成一种再合，写回时用现在的
 */
export function undoText(cur: Buffer, after: Buffer, before: Buffer): Buffer | null {
  const wide = utf16Of(cur)
  if (wide && wide === utf16Of(after) && wide === utf16Of(before)) {
    const dec = (b: Buffer) => Buffer.from(new TextDecoder(wide, { ignoreBOM: true }).decode(b), 'utf8')
    const r = undoText(dec(cur), dec(after), dec(before))
    const out = r && Buffer.from(r.toString('utf8'), 'utf16le')
    return out && wide === 'utf-16be' ? out.swap16() : out
  }
  const r = merge3(cur, after, before)
  if (r.kind === 'clean') return r.out
  if (r.kind === 'binary') return null
  const style = eolOf(cur)
  if (!style) return null
  const again = merge3(lf(cur), lf(after), lf(before))
  return again.kind === 'clean' ? (style === '\r\n' ? crlf(again.out) : again.out) : null
}

/** 整个文件统一用哪种换行；混着用的返回空 */
function eolOf(b: Buffer): '\n' | '\r\n' | '' {
  const s = b.toString('latin1')
  const all = s.split('\n').length - 1
  const win = s.split('\r\n').length - 1
  return win === 0 ? '\n' : win === all ? '\r\n' : ''
}

interface Plan {
  file: string
  abs: string
  content: Buffer | null
  mode?: number
}

const modeOf = (s: Snap, old?: number) => ('h' in s ? s.mode : old)

/**
 * 现在就是哪一步改之前的样子（先单独撤过这个文件、用户自己还原过）：从那一步起都不用再撤；都不是返回 -1。
 * 还拿后面的步子去合的话，同一处改过两轮的会算成冲突，整个对话都撤不了
 */
function alreadyAt(cur: Buffer | null, steps: { step: Step }[]) {
  const h = cur && hash(cur)
  return steps
    .map(({ step: { from } }) => ('gone' in from ? cur === null : 'h' in from && from.h === h))
    .lastIndexOf(true)
}

/**
 * 一个文件从现在的样子往回撤；撤不了返回原因。earlier 是这个对话更早几轮改它的几步（这次不撤）：
 * 现在的样子比那几轮还早（单独撤一个文件会连着每一轮一起撤），这几步早就不在了，不用动
 */
async function undoOne(
  file: string,
  abs: string,
  steps: { owner: string; step: Step }[],
  earlier: { step: Step }[],
): Promise<Plan | string> {
  let cur: Buffer | null = await readFile(abs).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  let mode: number | undefined
  for (let i = steps.length - 1; i >= 0; i--) {
    const { owner, step } = steps[i]
    const after = await snapBytes(owner, step.to)
    const intact = same(cur, after)
    const undone = intact ? -1 : alreadyAt(cur, steps.slice(0, i + 1))
    if (undone >= 0) {
      i = undone
      mode = modeOf(steps[i].step.from, mode)
      continue
    }
    if (!intact && alreadyAt(cur, earlier) >= 0) break
    const before = await snapBytes(owner, step.from)
    mode = modeOf(step.from, mode)
    if (intact) cur = before
    else if (cur === null) return t('这个文件后来被删掉了')
    else if (before === null) return t('这一轮新建的文件后来又被改过')
    else if (after === null) return t('这一轮删掉的文件后来又建了回来')
    else {
      cur = undoText(cur, after, before)
      if (!cur) return t('这一轮改过的地方后来又被改过')
    }
  }
  return { file, abs, content: cur, mode }
}

/**
 * 撤完要不要把它从 P4 的待提交里收回去：最近一次是面板打开的（签出、加进去），不是用户自己打开的。看这个对话的每一轮，不只看要撤的这几轮。
 * 签出的只在和库里一字不差时才真的收（p4-undo.ts 的 revert -a），还带着别的一轮、别的对话的改动就留着；
 * 加进去的没有库里的版本可比，看有没有回到加之前的内容
 */
function closeOf(history: Manifest[], file: string, content: Buffer | null): UndoFile['close'] {
  const opened = history.filter((m) => m.files[file]?.p4 && m.files[file].p4 !== 'open').at(-1)?.files[file]
  const from = opened?.steps[0].from
  if (!content || !from || !('h' in from)) return undefined
  if (opened.p4 === 'edit') return 'edit'
  return from.h === hash(content) ? 'add' : undefined
}

/** 改之前用户自己就打开着的（mine）、中间删掉或挪走过以后 P4 可能不认识了的（readd）：写回去以后也要照原样打开着 */
function openedOf(
  history: Manifest[],
  file: string,
  p: { content: Buffer | null; close: UndoFile['close']; steps: { step: Step }[] },
): Pick<UndoFile, 'mine' | 'readd'> {
  const known = history.flatMap((m) => (m.files[file]?.p4 ? [m.files[file]] : []))
  if (!known.length || p.content === null) return {}
  const added = p.close !== 'add' && known.some((f) => f.p4 !== 'edit') && p.steps.some((s) => 'gone' in s.step.to)
  return {
    ...(known.every((f) => f.p4 === 'open') ? { mine: true } : {}),
    ...(added ? { readd: known.flatMap((f) => f.cl ?? []).at(-1) ?? 'default' } : {}),
  }
}

export async function undoKept(cwd: string, spans: TreeSpan[], files: string[]): Promise<UndoResult> {
  const root = path.resolve(cwd)
  const loaded = await loadSpans(spans)
  const history = await historyOf(loaded)
  const [first] = loaded
  const before = history.filter((m) => m.owner === first?.owner && m.at < first.span.at)
  const plans: (Plan & { steps: { step: Step }[] })[] = []
  const conflicts: UndoConflict[] = []
  const left: string[] = []
  for (const file of files) {
    const abs = path.resolve(root, file)
    if (!abs.startsWith(root + path.sep)) {
      conflicts.push({ path: file, reason: t('文件不在项目目录里') })
      continue
    }
    const steps = loaded.flatMap(({ owner, span }) => (span.files[file]?.steps ?? []).map((step) => ({ owner, step })))
    // 有一步没有留底：前后接不上，整个文件都不动
    if (!steps.length || !steps.every((s) => kept(s.step))) {
      left.push(file)
      continue
    }
    const earlier = before.flatMap((m) => (m.files[file]?.steps ?? []).map((step) => ({ step })))
    // 以前撤掉了的那几步不再撤：之后别的对话又改了同一处（哪怕改成一样的），那是别人的。
    // 全撤过了又来撤的，可能是用户自己又改了回来：照样再撤一次，撞上了才当成没有可撤的
    const live = steps.filter((s) => !s.step.undone)
    let r = await undoOne(file, abs, live.length ? live : steps, earlier)
    if (typeof r === 'string' && !live.length) r = await undoOne(file, abs, [], earlier)
    if (typeof r === 'string') conflicts.push({ path: file, reason: r })
    else plans.push({ ...r, steps })
  }
  if (conflicts.length) return { ok: false, conflicts }
  if (!plans.length && left.length) throw new Error(t('这些文件都没有留底，撤不了'))
  const todo: Plan[] = []
  const track: UndoFile[] = []
  for (const p of plans) {
    const { abs, content } = p
    const close = closeOf(history, p.file, content)
    const open = openedOf(history, p.file, { content, close, steps: p.steps })
    const still = same(await readFile(abs).catch(() => null), content)
    if (!still) todo.push(p)
    // 内容用户自己还原过了，面板替它签出的那一下还在：照样收回去
    if (!still || close) track.push({ abs, content, close, still, ...open })
  }
  const p4 = track.length ? await p4Undo(root, track) : undefined
  const no = await p4?.before()
  if (no) throw new Error(no)
  for (const p of todo) {
    await restore(p)
    await touchedByUndo(first.owner, p.abs)
  }
  await noteUndone(
    loaded,
    plans.map((p) => p.file),
  )
  const { why: note, resolve } = (await p4?.after()) ?? { why: '', resolve: [] }
  return {
    ok: true,
    files: plans.map((p) => p.file),
    ...(left.length ? { left } : {}),
    ...(note ? { note } : {}),
    ...(resolve.length ? { resolve: plans.filter((p) => resolve.includes(p.abs)).map((p) => p.file) } : {}),
  }
}

/** 撤完记一笔。文件已经写回去了，记不上只是以后认不出来，不能让页面以为没撤成 */
async function noteUndone(loaded: LoadedSpan[], files: string[]) {
  for (const owner of new Set(loaded.map((l) => l.owner))) {
    const spans = loaded.filter((l) => l.owner === owner).map((l) => l.span.id)
    await markUndone(owner, spans, files).catch((e: Error) =>
      log.warn('task', '撤掉的改动没记上，之后审查可能还会带上它们', { task: owner, error: e.message }),
    )
  }
}

/** 这几段所属的对话的每一轮，按先后 */
async function historyOf(loaded: LoadedSpan[]): Promise<(Manifest & { owner: string })[]> {
  const owners = [...new Set(loaded.map((l) => l.owner))]
  return (await Promise.all(owners.map(async (owner) => (await readSpans(owner)).map((m) => ({ ...m, owner }))))).flat()
}

async function restore(p: Plan) {
  if (p.content === null) {
    await writable(p.abs)
    await unlink(p.abs).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    return
  }
  await mkdir(path.dirname(p.abs), { recursive: true })
  const mode = await writable(p.abs)
  const isNew = await readFile(p.abs).then(
    () => false,
    () => true,
  )
  await writeFile(p.abs, p.content)
  // 原来只读的设回只读；删掉了又写回来的照留底时的权限（可执行这类）
  if (mode !== undefined) await chmod(p.abs, mode)
  else if (isNew && p.mode !== undefined) await chmod(p.abs, p.mode)
}
