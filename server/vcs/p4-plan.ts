/**
 * P4 里改文件前后的签出规则（版本管理服务，ADR 0073）：Agent 改文件（内置钩子 p4-auto-open）、UE 保存资源、表格保存都用这一份。
 * 以前钩子、UE 插件、表格插件各写一份：2026-11-23「改动不进默认 Changelist」在面板和 UE 各修了一遍，表格那份还只签只读文件。
 *
 * 规则（用户 2026-11-23 定）：
 * - 在库里、还没打开的：改之前 p4 edit 进 default（不论文件是不是只读——allwrite 的 client、手动去掉过只读的文件照样要签出）；
 * - 已经在当前 client 某个 pending 里的：不动，留在原 changelist；
 * - 库里没有的、库里已删除的、本地没有的：写完以后 p4 add 进 default；
 * - 标了删除还没提交、又有了新内容的（先删掉又在老位置建同名，A 改名成 B 再建一个 A）：改记成对它的改动，留在原 changelist。
 *   以前当成「已打开」不管，提交时库里的文件照样被删，新内容只留在本机（2026-12-23）；
 * - 不在这个 client 视图里的：不归 P4 管，跳过；
 * - 不管远端有没有更新、不 sync；只有没法合并的资源（二进制）本地落后、或别人也打开着时列进 stale，由调用方先问用户
 *   （2026-11-26 复盘 P0-1：库里新了两版、别人还开着的 xlsx 被 Agent 直接改了，提交时只能二选一丢掉一边）
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { parseZtag, type P4Run } from '../p4-split.ts'
import { p4Esc, p4LocalFile, p4Special, p4Unesc } from './p4-path.ts'

/** 这些报错说明文件本来就不归这个 client 管（不在视图里、不在工作区根下）：不是出错，跳过 */
export const P4_NOT_OURS = /not in client view|not under client's root|is not under client/i
/** fstat 对还没进库的文件报的：这类文件写完后 add */
const NOT_IN_DEPOT = /no such file|not on client/i
/** .p4ignore 里写了的文件：用户本来就不想提交，add 被拒不算出错 */
const IGNORED = /ignored file can't be added|ignored file/i
/** 没法合并的文件类型（p4 的 headType：binary、binary+l、ubinary、apple、resource） */
const UNMERGEABLE = /binary|apple|resource/i

/** 本地版本落后于 P4 最新版、或别人也打开着的没法合并的资源 */
export interface P4Stale {
  file: string
  have: number
  head: number
  /** 别的 client 也打开着这个文件的人数（p4 fstat 的 otherOpen）；没有时不带 */
  others?: number
}

export interface P4WritePlan {
  /** 改之前要 p4 edit 的 */
  edit: string[]
  /** 写完以后要 p4 add 的 */
  add: string[]
  /** 已经打开着（在某个 pending 里）的：不动 */
  opened: string[]
  /** 其中标了删除（delete、move/delete）、又要有新内容的：已经列在 edit / add 里，p4Open 会改记成改动。没有时不带 */
  dropped?: string[]
  stale: P4Stale[]
  /** fstat 整个失败（连不上、没登录）的原因 */
  error?: string
}

/** 比是不是同一个文件用：正斜杠，Windows 上不分大小写 */
export const fileKey = (p: string) => {
  const s = path.resolve(p).replace(/\\/g, '/')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

const lineKey = (l: string) => {
  const s = l.replace(/\\/g, '/')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

/** 问一次 P4（fstat），算出这批文件改前要签出哪些、改后要 add 哪些 */
export async function p4WritePlan(
  run: P4Run,
  files: string[],
  exists: (f: string) => boolean = existsSync,
): Promise<P4WritePlan> {
  const plan: P4WritePlan = { edit: [], add: [], opened: [], stale: [] }
  if (!files.length) return plan
  const st = await run([
    '-ztag',
    'fstat',
    '-T',
    'clientFile,headAction,headType,headRev,haveRev,action,otherOpen',
    ...files.map(p4Esc),
  ])
  const recs = new Map(
    parseZtag(st.out)
      .filter((r) => r.clientFile)
      .map((r) => [fileKey(r.clientFile), r]),
  )
  const errLines = st.err.split(/\r?\n/).filter((l) => l.trim())
  const real = errLines.filter((l) => !P4_NOT_OURS.test(l) && !NOT_IN_DEPOT.test(l))
  if (!recs.size && real.length) return { ...plan, error: real.map((l) => l.trim()).join('；') }
  for (const f of files) {
    const r = recs.get(fileKey(f))
    if (!r) {
      // 报错行里带着这个文件、并且说不归这个 client 管：跳过；其余不在库里的写完后 add
      const line = errLines.find((l) => lineKey(p4Unesc(l)).includes(fileKey(f)))
      if (!line || !P4_NOT_OURS.test(line)) plan.add.push(f)
      continue
    }
    const gone = /delete/.test(r.action ?? '')
    if (gone) (plan.dropped ??= []).push(f)
    if (r.action && !gone) plan.opened.push(f)
    else if (/delete/.test(r.headAction ?? '') || !exists(f)) plan.add.push(f)
    else {
      plan.edit.push(f)
      const have = Number(r.haveRev || 0)
      const head = Number(r.headRev || 0)
      const others = Number(r.otherOpen || 0)
      if (UNMERGEABLE.test(r.headType ?? '') && (have < head || others > 0))
        plan.stale.push({ file: f, have, head, ...(others > 0 ? { others } : {}) })
    }
  }
  return plan
}

/** p4 说「没办成」的几种写法（stdout 和 stderr 都会出现，退出码常常还是 0）：改名盖到库里另一个文件上时说的是 is synced; use -f */
export const P4_REFUSED =
  / can't |file\(s\) not |no such file|contains wildcards|access denied|no permission|not reverted|use -f to force move/i
/** 说的是已经打开着的：在某个 changelist 里了（「can't change from change 16」是在另一个编号里，留在原处），不算没办成 */
const ALREADY =
  /currently opened|can't change from (?:change \d+|default change)|\(already opened for (?!(?:move\/)?delete)/i
/** 标着删除，edit / add 都不肯 */
export const P4_DROPPED = /\(already opened for (?:move\/)?delete\)/i
/** 库里已经有同名文件，add 不肯（本地删掉、没经过 P4，又写了一个） */
const IN_DEPOT = /can't add existing file/i

const linesOf = (s: string) => s.split(/\r?\n/).filter((l) => l.trim())

/**
 * 一次 edit / add 的输出里没办成的那几行（已打开、被忽略、不归这个 client 管的不算）。
 * 只看退出码和 stderr 不够：p4 把「can't edit / add …」写在 stdout、退出码还是 0
 */
export function p4Refusals(verb: 'edit' | 'add', r: Awaited<ReturnType<P4Run>>): string[] {
  const benign = (l: string) => ALREADY.test(l) || IGNORED.test(l) || P4_NOT_OURS.test(l)
  const bad = [
    // stderr 上的：edit 一律算；add 退出码是 0 时只算明确说没办成的
    ...linesOf(r.err).filter((l) => verb === 'edit' || !r.ok || P4_REFUSED.test(l)),
    ...linesOf(r.out).filter((l) => P4_REFUSED.test(l)),
  ].filter((l) => !benign(l))
  // 退出码不是 0、又没认出是哪一行：原样带出去，不当成功。只说了忽略、不归这里管的不算
  if (!bad.length && !r.ok && ![...linesOf(r.err), ...linesOf(r.out)].some(benign))
    bad.push((r.err || r.out).trim() || `p4 ${verb} 没有成功，也没说原因`)
  return bad
}

async function openOnce(run: P4Run, verb: 'edit' | 'add', change: string, files: string[]) {
  // add 认的是原样的文件名，带特殊字符时要 -f；edit 认转义过的（./p4-path.ts）
  const args =
    verb === 'add'
      ? [...(files.some(p4Special) ? ['-f'] : []), '-c', change, ...files]
      : ['-c', change, ...files.map(p4Esc)]
  return p4Refusals(verb, await run([verb, ...args]))
}

/**
 * p4 edit / add 进 default changelist。返回出错原因（没有就是成功）；已打开、被 .p4ignore 忽略、不归这个 client 管的不算错。
 * 标着删除的改记成改动、留在原 changelist；要 add 却在库里的改成签出。files 是本地路径（原样的，不用转义）。
 * change 是另外指定的 changelist（撤销时加回原来那个）
 */
export async function p4Open(
  run: P4Run,
  verb: 'edit' | 'add',
  files: string[],
  change = 'default',
): Promise<string | undefined> {
  if (!files.length) return undefined
  const local = files.map(p4LocalFile)
  const bad = await openOnce(run, verb, change, local)
  const left = bad.filter((l) => !P4_DROPPED.test(l) && !IN_DEPOT.test(l))
  if (bad.some((l) => P4_DROPPED.test(l))) left.push(...(await reviveDropped(run, local)))
  if (bad.some((l) => IN_DEPOT.test(l))) {
    const recs = await fstatOf(run, 'headAction,action', local)
    // 标着删除的上面已经处理过；剩下在库里、没打开的才是要改成签出的
    const there = recs.filter((r) => !r.action && !/delete/.test(r.headAction ?? '')).map((r) => r.clientFile)
    if (there.length) left.push(...(await openOnce(run, 'edit', change, there)))
  }
  return [...new Set(left.map((l) => l.trim()))].map(explain).join('；') || undefined
}

/** p4 的原话后面补一句怎么办：光看「not on client」不知道是什么意思 */
const explain = (l: string) =>
  /file\(s\) not on client/i.test(l) ? `${l}（库里有、这个工作区没同步过，要先 p4 sync 它才能签出）` : l

async function fstatOf(run: P4Run, fields: string, files: string[]) {
  // depotFile 用不上也要带：parseZtag 靠每条记录开头那个键分条
  const r = await run(['-ztag', 'fstat', '-T', `depotFile,clientFile,${fields}`, ...files.map(p4Esc)])
  return parseZtag(r.out).filter((x) => x.clientFile)
}

/**
 * 标着删除、现在又有新内容的文件：取消删除（-k 只改服务器上的记录，不动本地文件），再签出，都留在原来的 changelist。
 * 改名走的（move/delete）先把新名字那头改成单纯的新增（p4 add -d），两头才分得开：新名字的内容照样交得上去，只是历史不连着。
 * 返回没办成的原因
 */
async function reviveDropped(run: P4Run, files: string[]): Promise<string[]> {
  const bad: string[] = []
  for (const r of await fstatOf(run, 'headAction,action,change,movedFile', files)) {
    if (!/delete/.test(r.action ?? '')) continue
    // 没有新内容（没写成）就还是删除，不替用户撤
    if (!existsSync(r.clientFile)) {
      bad.push(`${r.depotFile} 标着删除，本地也没有这个文件`)
      continue
    }
    // movedFile 是转义过的库路径，add 要原样的。拆没拆开看下一步退不退得掉：新名字那份不在磁盘上时 p4 会报 chmod 出错、退出码 1，其实已经拆开了
    const split =
      r.action === 'move/delete' && r.movedFile ? await run(['add', '-d', '-f', p4Unesc(r.movedFile)]) : undefined
    const x = await run(['revert', '-k', p4Esc(r.clientFile)])
    const why = [...linesOf(x.err), ...linesOf(x.out).filter((l) => P4_REFUSED.test(l))]
    if (!x.ok && !why.length) why.push(x.out.trim() || 'p4 revert 没有成功，也没说原因')
    if (why.length) {
      bad.push([...(split ? linesOf(split.err) : []), ...why].join('；'))
      continue
    }
    // 这期间库里也被别人删掉了的：签出会在提交时被拒（edit of deleted file），按新文件加回去
    const verb = /delete/.test(r.headAction ?? '') ? 'add' : 'edit'
    bad.push(...(await openOnce(run, verb, r.change || 'default', [r.clientFile])))
  }
  return bad
}
