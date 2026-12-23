/**
 * 撤销留底时 P4 那边怎么跟上（ADR 0112）：文件写回去了，签出状态和变更列表也要回到改之前的样子。
 * 只在撤销时问 P4，平时改文件不多跑命令。P4 连不上时文件照样写回去，原因带给用户。
 *
 * - 要写回的文件没签出着（改完已经提交了、面板没赶上签出）：先签出，P4 不让签出（被别人锁住）就整个不撤；删除已经提交了的重新加进去；
 * - 撤完不该有这个文件的：只是本地加进去的取消打开，库里已经有了的记成删除；
 * - 标着删除、改了名的：取消删除，改名那一对拆开，留在原来的变更列表里；
 * - 只在本地加过、还没提交就被删掉、挪走的：P4 那边已经不认识了，写回去以后加回原来的变更列表；
 * - 是这个对话让它打开的（面板替它签出、加进去、它自己删的），撤完又和改之前一样：收回去，不在待提交里留一个没改动的文件。
 *   之前就打开着的不动；
 * - 用户同步过别人的新版本、还没 resolve 的：照样写回去，签出留着（P4 也不让收），告诉用户提交前要先 resolve，面板不替他合并
 */
import { chmod, stat } from 'node:fs/promises'
import { p4Runner, parseZtag, type P4Run } from '../../p4-split.ts'
import { detectVcs } from '../../vcs/detect.ts'
import { p4Esc } from '../../vcs/p4-path.ts'
import { p4Open } from '../../vcs/p4-plan.ts'
import { isUnresolved, UNRESOLVED } from '../../vcs/p4-resolve.ts'
import { p4Why } from '../../vcs/p4-why.ts'
import { vcsDown } from '../../vcs/run.ts'
import { forgetTracked } from '../../vcs/tracked-files.ts'
import { t } from '../../../shared/i18n.ts'
import { absKey } from './ledger.ts'

export interface UndoFile {
  abs: string
  /** 撤完是什么内容；null 是撤完没有这个文件 */
  content: Buffer | null
  /**
   * 面板让它打开的：edit 是签出（和库里一样就收回），add 是把本来不在库里的加了进去、撤完又回到加之前的内容（取消打开）。
   * 不写就是用户自己打开的
   */
  close?: 'edit' | 'add'
  /** 改之前用户自己就打开着的：取消删除以后留着，和库里一样也不收回 */
  mine?: boolean
  /** 改之前打开着、中间被删掉或挪走过：P4 不认识它了（本来就只是本地加进去的）就加回这个变更列表 */
  readd?: string
  /** 磁盘上已经是撤完的样子（用户自己还原过、单独撤过）：不用写，也就不签出，只看要不要收回去 */
  still?: boolean
}

const CHUNK = 50
/** 用户点着等：一条命令最多等这么久，P4 没响应就当连不上，文件照样写回去 */
const WAIT_MS = 15_000

export interface P4Undo {
  /** 写文件之前：要写回的先签出。返回不能撤的原因，空串是可以写了 */
  before(): Promise<string>
  /** 写完之后：删除、改名、签出都收拾好。why 是没办成的原因，空串是都好了；resolve 是还要用户先 resolve 才能提交的 */
  after(): Promise<{ why: string; resolve: string[] }>
}

/** dir 不在 P4 工作区里返回 undefined */
export async function p4Undo(dir: string, files: UndoFile[]): Promise<P4Undo | undefined> {
  const vcs = await detectVcs(dir).catch(() => undefined)
  if (vcs?.vcs !== 'p4') return undefined
  return p4UndoWith(p4Runner(dir, { auto: vcs.root, timeoutMs: WAIT_MS }), files)
}

export function p4UndoWith(run: P4Run, files: UndoFile[]): P4Undo {
  const back = files.filter((f) => f.content !== null)
  /** 撤之前没打开着的（撤完和库里一样就该照旧不打开）、标着删除的 */
  const shut = new Set<string>()
  const dropped = new Set<string>()
  /** 库里没有、也没打开着的，写回来要重新加进去（文件 → 变更列表）：删除提交过了、本地加进去的取消打开了 */
  const again = new Map<string, string>()
  let down = ''

  const states = async (list = back) => {
    const out = new Map<string, Record<string, string>>()
    for (let i = 0; i < list.length; i += CHUNK) {
      const part = list.slice(i, i + CHUNK).map((f) => p4Esc(f.abs))
      const r = await run(['-ztag', 'fstat', '-T', `clientFile,action,headAction,${UNRESOLVED}`, ...part])
      const recs = parseZtag(r.out).filter((x) => x.clientFile)
      for (const x of recs) out.set(absKey(x.clientFile), x)
      const why = recs.length ? '' : p4Why(r.err)
      if (why) return why
    }
    return out
  }

  /** 收回签出：和库里一字不差的才收（-a，只读也跟着设回去）；all 时还有别的改动的也取消打开，只动 P4 的记录、不动文件（-k） */
  const unopen = async (list: string[], all: boolean) => {
    const bad: string[] = []
    for (let i = 0; i < list.length; i += CHUNK)
      for (const how of all ? ['-a', '-k'] : ['-a'])
        bad.push(p4Why((await run(['revert', how, ...list.slice(i, i + CHUNK).map(p4Esc)])).err))
    return bad.filter(Boolean).join('；')
  }

  return {
    async before() {
      const st = back.length ? await states() : new Map<string, Record<string, string>>()
      if (typeof st === 'string') {
        down = st
        return ''
      }
      const edit: string[] = []
      for (const f of back) {
        if (f.still) continue
        const x = st.get(absKey(f.abs))
        if (/delete/.test(x?.action ?? '')) dropped.add(f.abs)
        else if (!x && f.readd) again.set(f.abs, f.readd)
        else if (x && !x.action) {
          if (/delete/.test(x.headAction ?? '')) again.set(f.abs, f.readd ?? 'default')
          else {
            shut.add(f.abs)
            edit.push(f.abs)
          }
        }
      }
      // 文件不在磁盘上时 p4 edit 只在服务器上记一笔、报一句 chmod 出错，不影响后面写回去
      const bad = edit.length ? await p4Open(run, 'edit', edit) : undefined
      if (!bad || /chmod|No such file or directory/i.test(bad)) return ''
      if (vcsDown(bad)) {
        down = bad
        return ''
      }
      // 一起签出的别的文件已经打开了：收回去，不然「什么都没撤」却在待提交里多出几个没改动的文件
      await unopen(edit, true)
      return t('P4 不让签出，什么都没撤：{reason}', { reason: bad })
    },
    async after() {
      if (down) return { why: down, resolve: [] }
      const bad: string[] = []
      const gone = files.filter((f) => f.content === null).map((f) => f.abs)
      if (gone.length) bad.push(await forgetTracked(run, gone))
      // 改名的那一对拆开以后原来的名字标着删除：和自己删掉的一样取消删除
      const st = back.length ? await states() : new Map<string, Record<string, string>>()
      if (typeof st === 'string') return { why: [...bad, st].filter(Boolean).join('；'), resolve: [] }
      for (const f of back) if (/delete/.test(st.get(absKey(f.abs))?.action ?? '')) dropped.add(f.abs)
      if (dropped.size) bad.push((await p4Open(run, 'edit', [...dropped])) ?? '')
      for (const to of new Set(again.values())) {
        const list = [...again].filter(([, change]) => change === to).map(([f]) => f)
        const no = await p4Open(run, 'add', list, to)
        // 原来那个变更列表这期间提交掉、删掉了：放进默认的
        bad.push((no && to !== 'default' ? await p4Open(run, 'add', list) : no) ?? '')
      }
      const same = back
        .filter((f) => f.close === 'edit' || shut.has(f.abs) || (dropped.has(f.abs) && !f.mine))
        .map((f) => f.abs)
      const added = back.filter((f) => f.close === 'add').map((f) => f.abs)
      bad.push(await unopen(same, false), await unopen(added, true))
      const has = (m: typeof st, f: UndoFile) => isUnresolved(m.get(absKey(f.abs)) ?? {})
      // 取消打开的已经不用 resolve 了：平时没有这种文件，一条命令都不多跑
      const maybe = back.filter((f) => has(st, f))
      const now = maybe.length ? await states(maybe) : st
      const resolve = typeof now === 'string' ? maybe : maybe.filter((f) => has(now, f))
      return { why: bad.filter(Boolean).join('；'), resolve: resolve.map((f) => f.abs) }
    },
  }
}

/** 只读的文件也写得进去；写完照原来的样子设回去（P4 已经签出的本来就可写，这里不动） */
export async function writable(abs: string): Promise<number | undefined> {
  const st = await stat(abs).catch(() => null)
  if (!st || st.mode & 0o200) return undefined
  await chmod(abs, st.mode | 0o200)
  return st.mode & 0o777
}
