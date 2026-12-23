/**
 * 命令行改的文件（ADR 0112）：编辑工具以外的改动（脚本、生成代码、格式化）没有「改之前」可留，但卡片上要列出来，不能装作没改。
 *
 * 不全盘扫描（大仓库几十万个文件），从这几处凑候选，再看是不是在这个对话的命令跑着的时候改的：
 * - P4：这个目录里打开着的文件（跑第一条命令时、收尾时各问一次，不是每条命令都问），命令新打开的、动过内容的；
 * - 命令里写着的路径（`gen.py --out Config/a.json`、`echo … > b.txt`）：跑之前先记下样子，收尾时比。
 *   跑之前确实没有、之后有了的是新建的，「改之前」是知道的，照样有差异、能撤；
 * - P4 项目在 Windows / macOS 上：盯着项目目录（和文件索引共用一个系统监听），收到改动通知的再问一次 P4 是不是真的变了、是不是忽略的。
 * Linux 上、不是 P4 的项目里不盯目录，命令改了、没写在命令里、也没签出的文件看不出来
 */
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { commandsOf } from '../../../shared/shell/commands.ts'
import { readOnlyCommand } from '../../../shared/shell/read-only.ts'
import { log } from '../../log.ts'
import { p4Runner, parseZtag, type P4Run } from '../../p4-split.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { detectVcs } from '../../vcs/detect.ts'
import { p4Esc, p4Tree } from '../../vcs/p4-path.ts'
import { p4Why } from '../../vcs/p4-why.ts'
import { TREE_SKIP, watchTree, type TreeWatch } from '../../watch/tree.ts'
import { queued } from '../queue.ts'
import { absKey, commandRan, relIn } from './ledger.ts'

/** 收尾时问 P4 最多等这么久：服务器没响应不能把这一轮的收尾拖住 */
const P4_WAIT_MS = 8_000
/** 一条命令里最多看这么多个词；一个词是目录时最多看里面这么多个文件 */
const WORDS_MAX = 200
const DIR_MAX = 500
/** 盯目录时最多记这么多个；没签出的候选最多拿这么多个去问 P4 */
const WATCHED_MAX = 5_000
const ASK_MAX = 200
/** 卡片上最多列这么多个命令改的文件 */
export const COMMAND_FILES_MAX = 1_000
/** 文件系统的时间戳比时钟粗一点；命令退出后写盘还可能晚一点到 */
const EARLY_MS = 50
const LATE_MS = 1_500

type Mark = { mtime: number; size: number } | null
/** 打开着的文件（absKey → 路径、动作、变更列表）；undefined 是问不到 P4 */
type Opened = Map<string, { file: string; action: string }> | undefined

interface Track {
  dir: string
  p4: boolean
  root: string
  /** 命令跑着的时间段；还没跑完的（后台命令、没等到工具后）end 是空的 */
  runs: { id?: string; start: number; end?: number }[]
  /** 命令里写着的路径，跑之前的样子 */
  words: Map<string, Mark>
  /** 命令里写着的目录：收尾时看一层 */
  dirs: Set<string>
  watched: Set<string>
  watch?: TreeWatch
  /** 第一条命令之前打开着哪些 */
  opened?: Promise<Opened>
}

const tracks = taskMap<Track>('turn-keep 这一轮跑过的命令') // 运行时（task-state 登记，对话删掉时跟着清）：重启后那一轮命令改的可能列不全

const statOf = (f: string): Promise<{ mark: Mark; dir: boolean }> =>
  stat(f).then(
    (s) => ({ mark: s.isFile() ? { mtime: s.mtimeMs, size: s.size } : null, dir: s.isDirectory() }),
    () => ({ mark: null, dir: false }),
  )

/** 生成物、依赖这类目录，点开头的目录：改了也不算项目的改动 */
export const skipped = (rel: string) =>
  rel
    .split('/')
    .slice(0, -1)
    .some((x) => TREE_SKIP.has(x) || x.startsWith('.'))

/** 命令里像路径的词，按命令的执行目录和它 cd 过的目录各算一遍 */
function wordsOf(command: string, dir: string): string[] {
  const bases = new Set([dir])
  for (const c of commandsOf(command)) for (const cd of c.cds) bases.add(path.resolve(dir, cd.to))
  const out = new Set<string>()
  for (const w of command.split(/[\s'"`=;|&<>(),]+/)) {
    if (!w || w.startsWith('-') || w.length > 400 || /[*?$]|:\/\//.test(w)) continue
    for (const b of bases) {
      const abs = path.resolve(b, w)
      const rel = relIn(dir, abs)
      if (rel && !skipped(rel)) out.add(abs)
    }
    if (out.size >= WORDS_MAX) break
  }
  return [...out]
}

/**
 * 工具前：Agent 要跑一条命令。id 是这次调用的编号，工具后按它收；一直没收的（交给面板后台跑的）算到这一轮结束。
 * also：命令里没写出来、但认得出会动到的文件（整个删掉的目录里装不下留底的那些）。只读的命令（查找、看文件）不记
 */
export const commandStarts = async (taskId: string, dir: string, command: string, id?: string, also: string[] = []) => {
  if (readOnlyCommand(command)) return
  await commandRan(taskId)
  // 排队：几条命令一起来时只建一份记录
  await queued(taskId, () => started(taskId, dir, command, id, also), 'keep-commands')
}

async function started(taskId: string, dir: string, command: string, id: string | undefined, also: string[]) {
  let tr = tracks.get(taskId)
  if (!tr || tr.dir !== path.resolve(dir)) {
    tr?.watch?.close()
    const vcs = await detectVcs(dir).catch(() => undefined)
    const p4 = vcs?.vcs === 'p4'
    tr = {
      dir: path.resolve(dir),
      p4,
      root: vcs?.root ?? dir,
      runs: [],
      words: new Map(),
      dirs: new Set(),
      watched: new Set(),
    }
    tracks.set(taskId, tr)
    if (p4) {
      const { watched } = tr
      tr.watch = watchTree(
        dir,
        (rel) => void (rel && watched.size < WATCHED_MAX && !skipped(rel) && watched.add(rel)),
        {
          recursiveOnly: true,
        },
      )
      // 不等它：命令起来要几十毫秒，问一次通常更快；问晚了只会少列一个命令刚删掉的文件
      tr.opened = openedIn(tr)
    }
  }
  const found = await Promise.all([...wordsOf(command, dir), ...also].map(async (f) => ({ f, ...(await statOf(f)) })))
  for (const { f, mark, dir: isDir } of found) {
    if (isDir) tr.dirs.add(f)
    else if (!tr.words.has(f)) tr.words.set(f, mark)
  }
  tr.runs.push({ id, start: Date.now() })
}

/** 工具后：这条命令跑完了 */
export function commandEnds(taskId: string, id?: string) {
  const runs = tracks.get(taskId)?.runs ?? []
  const run = (id && runs.find((r) => r.id === id)) || runs.filter((r) => r.end === undefined && !r.id).at(-1)
  if (run) run.end = Date.now()
}

const p4Of = (tr: Track): P4Run => p4Runner(tr.dir, { auto: tr.root, timeoutMs: P4_WAIT_MS })

async function openedIn(tr: Track): Promise<Opened> {
  const r = await p4Of(tr)(['-ztag', 'fstat', '-Ro', '-T', 'clientFile,action', p4Tree(tr.dir)])
  const why = r.ok ? '' : p4Why(r.err)
  if (why) {
    log.info('task', '问不到 P4 打开着哪些文件，命令改的可能列不全', { dir: tr.dir, error: why })
    return undefined
  }
  return new Map(
    parseZtag(r.out)
      .filter((x) => x.clientFile)
      .map((x) => [absKey(x.clientFile), { file: x.clientFile, action: x.action ?? '' }]),
  )
}

/** 收下这一轮跑过的命令，交给 commandFiles 慢慢查；没跑过命令返回 undefined */
export function takeCommands(taskId: string) {
  const tr = tracks.get(taskId)
  tracks.delete(taskId)
  tr?.watch?.close()
  return tr && { tr, end: Date.now() }
}

/** 只看不收：这一轮到现在为止跑过的命令（评审、收尾时要知道现在改了什么，这一轮还没完） */
export function peekCommands(taskId: string) {
  const tr = tracks.get(taskId)
  return tr && { tr, end: Date.now() }
}

export interface CommandFile {
  /** 相对项目目录 */
  rel: string
  /** 跑之前确实没有这个文件 */
  born?: boolean
}

/**
 * 这一轮的命令改了哪些文件。known：已经有留底的、at 这一刻以后别的对话改过的，不再列。
 * unsure：问不到 P4，可能没列全；cut：这一轮开始时还问得到、现在忽然问不到了（一直问不到的是本机没有能用的 p4，等也没用）
 */
export async function commandFiles(
  { tr, end }: NonNullable<ReturnType<typeof takeCommands>>,
  known: (abs: string, at: number) => boolean,
): Promise<{ files: CommandFile[]; unsure: boolean; cut: boolean }> {
  const during = (at: number) => tr.runs.some((r) => at >= r.start - EARLY_MS && at <= (r.end ?? end) + LATE_MS)
  const since = tr.runs[0]?.start ?? end
  const out = new Map<string, CommandFile>()
  const born = new Set([...tr.words].flatMap(([f, was]) => (was ? [] : [absKey(f)])))
  /**
   * 是不是别的对话改的，拿文件最后写的时间和它最后动手的时间比：只看命令开始以后动没动过不够，
   * 别的对话刚改完、这边的命令紧接着开始，几十毫秒之内两边分不开。文件没了的没有写的时间，按命令开始算
   */
  const others = async (abs: string) => known(abs, ((await statOf(abs)).mark?.mtime ?? since - EARLY_MS) - 2)
  const add = async (abs: string) => {
    const rel = relIn(tr.dir, abs)
    const k = absKey(abs)
    if (rel && !(await others(abs))) out.set(k, { rel, ...(born.has(k) ? { born: true } : {}) })
  }
  const before = tr.p4 ? await tr.opened : undefined
  const now = tr.p4 ? await openedIn(tr) : undefined
  for (const [k, { file, action }] of now ?? []) {
    const isNew = !!before && before.get(k)?.action !== action
    // 只签出没改内容的不算改了；新加的、删掉的、改了名的，动作本身就是改动
    if (isNew && action !== 'edit') await add(file)
    else if (during((await statOf(file)).mark?.mtime ?? 0)) await add(file)
  }
  // 命令里写着的、监听到的：没签出（或者不是 P4），P4 项目里要再问一次
  const loose: string[] = []
  const look = async (abs: string, was?: Mark) => {
    const { mark } = await statOf(abs)
    if (now?.has(absKey(abs))) return
    if (was === undefined) {
      if (mark && during(mark.mtime)) loose.push(abs)
      return
    }
    if (mark?.mtime === was?.mtime && mark?.size === was?.size) return
    // 时间比命令还早的是整个挪过来、拷过来的（保留了原来的时间），也是命令干的；晚的是命令跑完以后别人改的
    if (!mark || during(mark.mtime) || mark.mtime < since) loose.push(abs)
  }
  for (const [f, was] of tr.words) await look(f, was)
  for (const d of tr.dirs)
    for (const e of (await readdir(d, { withFileTypes: true }).catch(() => [])).slice(0, DIR_MAX))
      if (e.isFile()) await look(path.join(d, e.name))
  for (const rel of tr.watched) await look(path.join(tr.dir, rel))
  const uniq: string[] = []
  for (const f of new Map(loose.map((x) => [absKey(x), x])).values()) if (!(await others(f))) uniq.push(f)
  for (const f of now ? await differing(tr, uniq.slice(0, ASK_MAX)) : uniq) await add(f)
  const unsure = tr.p4 && !now
  return { files: [...out.values()].slice(0, COMMAND_FILES_MAX), unsure, cut: unsure && !!before }
}

/** 这些没签出的文件里，和 P4 的版本不一样的、P4 还不认识的（.p4ignore 里写了的不算） */
async function differing(tr: Track, files: string[]): Promise<string[]> {
  if (!files.length) return []
  const r = await p4Of(tr)(['-ztag', 'reconcile', '-n', ...files.map(p4Esc)])
  const got = parseZtag(r.out).flatMap((x) => (x.clientFile ? [absKey(x.clientFile)] : []))
  // 问不出来（没权限、超时）时宁可多列
  if (!got.length && p4Why(r.err.replace(/^.*no file\(s\) to reconcile.*$/gim, ''))) return files
  const set = new Set(got)
  return files.filter((f) => set.has(absKey(f)))
}
