import { vcsDown, vcsExec, vcsWhy } from './vcs/run.ts'
import { isInside } from '../shared/doc-root.ts'
import { p4Pattern } from './vcs/p4-path.ts'
import { p4Why } from './vcs/p4-why.ts'
import { isUnresolved, RESOLVE_NEXT, UNRESOLVED } from './vcs/p4-resolve.ts'

/**
 * P4 按文件类型分 changelist：C++、表格、Lua、其他各放一个 pending。
 * 以前只把分桶规则写进提示词，Agent 常常图省事建一个「[C++/Lua] …」把几类塞在一起（用户反馈过），
 * 现在由面板照规则执行：Agent 只给每类一句描述，分桶、建 changelist、reopen 都在这里做
 */

export type P4Bucket = 'C++' | 'XLSX' | 'Lua' | 'Other'

/** 分桶顺序：结果和提示里都按这个顺序列 */
export const P4_BUCKETS: P4Bucket[] = ['C++', 'XLSX', 'Lua', 'Other']

const CPP = new Set(['c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'inl', 'ixx', 'mm']) // 模块状态：常量，加载后不改
// 表格：配置表常见的是 Excel，也有导出成 csv 的
const TABLE = new Set(['xlsx', 'xlsm', 'xlsb', 'xls', 'csv']) // 模块状态：常量，加载后不改

/** 按扩展名分桶（depotFile 或本地路径都行） */
export function p4Bucket(file: string): P4Bucket {
  const name = file.split(/[\\/]/).pop() ?? file
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (CPP.has(ext)) return 'C++'
  if (TABLE.has(ext)) return 'XLSX'
  if (ext === 'lua') return 'Lua'
  return 'Other'
}

/** 跑一次 p4：返回退出码、stdout、stderr */
export type P4Run = (args: string[], stdin?: string) => Promise<{ ok: boolean; out: string; err: string }>

/**
 * 在项目目录里跑 p4：走版本管理服务的统一入口（server/vcs/run.ts，设 PWD、限流、计数）。
 * 顺带跑的（存盘、改文件前后的自动签出）带 auto（工作区根）：服务器刚超时过就不再等
 */
export function p4Runner(cwd: string, o: { auto?: string; timeoutMs?: number } = {}): P4Run {
  return async (args, stdin) => {
    const r = await vcsExec('p4', args, cwd, { ...o, stdin })
    const out = r.stdout.toString('utf8').replace(/\r\n/g, '\n').replace(/\n$/, '')
    const err = r.spawnError || r.timedOut || r.stalled ? vcsWhy('p4', args, r) : r.stderr.trim()
    return { ok: r.ok, out, err }
  }
}

/**
 * 解析 p4 -ztag 的输出：每条记录是一组「... key value」行，同一个 key 再出现时开始下一条。
 * 不能把空行当分隔：describe 的描述里可能带空行（多行描述），会把一条记录拆成两条，
 * status / depotFile 落到第二条里——已提交的 changelist 会被当成 pending，cherry-pick 报「没有打开的文件」。
 * P4 的每条记录都会重复首 key（change / depotFile / clientFile），按重复的 key 分条是可靠的
 */
export function parseZtag(out: string): Record<string, string>[] {
  const recs: Record<string, string>[] = []
  let cur: Record<string, string> | null = null
  for (const line of out.split(/\r?\n/)) {
    const m = /^\.\.\. (\S+)(?: (.*))?$/.exec(line)
    if (!m) continue
    const [, key, value = ''] = m
    if (!cur || key in cur) {
      cur = {}
      recs.push(cur)
    }
    cur[key] = value
  }
  return recs
}

/** 一句描述加上类型标签：Agent 自己写了标签（[C++] 或 [C++/Lua]）也换成这一类的 */
function describe(bucket: P4Bucket, text: string) {
  const body = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\[[^\]]*\]\s*/, '')
  return `[${bucket}] ${body}`
}

/**
 * 描述最长多少字（中日韩字符算 1 个，其余算半个）：P4V 的列表一行放得下，一眼看完改了什么。
 * 只写在提示词里时 Agent 常常写成一大段（根因、函数名、步骤），所以这里超了就退回让它改短
 */
export const P4_DESC_MAX = 25

/** 描述的长度：中日韩字符算 1，其余（字母、数字、空格、标点）算半个 */
export function descWidth(text: string) {
  const cjk = text.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g)?.length ?? 0
  return cjk + (text.length - cjk) / 2
}

/** 新建 pending 的表单：不写 Files，建出来是空的，再用 reopen 把文件挪进去 */
function changeSpec(desc: string) {
  return `Change: new\n\nDescription:\n\t${desc}\n`
}

export interface P4SplitInput {
  /** 从哪个 changelist 分：default 或一个 pending 的编号（把已经混在一起的拆开） */
  from?: string
  /** 只分这些文件（本地路径或 depot 路径）；不写只分这个对话改过的（见 P4SplitOptions.owner） */
  files?: string[]
  /** 每类一句中文描述，不带标签 */
  descriptions: Partial<Record<P4Bucket, string>>
}

export interface P4SplitOptions {
  /**
   * 项目外的文档根（见 shared/doc-root.ts）：这里面的文件不分、不挪，原样留着并列出来。
   * 提示词已经要求不纳管项目外的文档，这里再兜一层：Agent 照习惯 p4 add 了，也不会被分进 [Other] 一起交
   */
  skipUnder?: string
  /** 没写 files 时只分这个对话自己的，剩下的列出来说明是谁的（server/tasks/p4-owner.ts）；写了 files 的照写的分 */
  owner?: () => Promise<P4Owner>
}

/** 打开着的一个文件是谁的，按本地路径问 */
export interface P4Owner {
  /** 这个对话改过的、认领的 */
  mine: (abs: string) => boolean
  /** 改过它的别的对话（标题） */
  other: (abs: string) => string | undefined
  /** 是这个对话的，但它动手之前别的对话已经打开着、改过了，两边的改动都在里面 */
  shared: (abs: string) => string | undefined
}

/**
 * 挪完回读这个 changelist，返回其实没进去的文件。p4 reopen 对挪不动的文件只打一行警告、退出码还是 0
 * （和 cherry-pick 那次一样，见 vcs/p4-open-checked.ts），只看退出码会报「分好了」而 changelist 里少文件。
 * 回读本身失败时返回 undefined：不知道进没进，不能当成都进了
 */
async function notMoved(run: P4Run, change: string, files: string[]): Promise<string[] | undefined> {
  const r = await run(['-ztag', 'opened', '-c', change])
  if (!r.ok) return undefined
  const now = new Set(parseZtag(r.out).map((x) => x.depotFile))
  return files.filter((f) => !now.has(f))
}

/** 命令行长度有限（Windows 上约 32K 字符），一次最多问这么多个 */
const WHERE_BATCH = 100

/** depot 路径 → 本地路径；不在工作区映射里的不在里面。P4 出错时返回原因 */
async function localPaths(run: P4Run, depotFiles: string[]) {
  const out = new Map<string, string>()
  for (let i = 0; i < depotFiles.length; i += WHERE_BATCH) {
    const r = await run(['-ztag', 'where', ...depotFiles.slice(i, i + WHERE_BATCH)])
    const recs = parseZtag(r.out).filter((x) => x.depotFile && x.path)
    for (const x of recs) out.set(x.depotFile, x.path)
    const why = recs.length ? '' : p4Why(r.err)
    if (why) return why
  }
  return out
}

/**
 * 问 P4 时出错了：照实说，不说成「没有打开的文件」，也不说成「不是这个对话改的」。那样 Agent 会以为自己没改过，或者跑去重新签出。
 * 连不上的等恢复就行；编号不存在、没登录这类等也没用，要照 p4 的原话处理
 */
const askFailed = (why: string) => ({
  ok: false,
  info: vcsDown(why)
    ? `问不到 P4 现在打开着哪些文件，一个都没分：${why}。不是没改过：等 P4 恢复了照原样再调用一次，一直连不上就告诉用户。`
    : `p4 报错，查不了打开着哪些文件，一个都没分：${why}。from、files 写错了就改对再调用；没登录、没权限这类原样告诉用户。`,
})

/** 列文件名最多几个：别的对话打开着几百个资源时不能把结果撑满 */
const LEFT_SHOWN = 10
const some = (list: string[]) =>
  `${list.slice(0, LEFT_SHOWN).join('、')}${list.length > LEFT_SHOWN ? ` 等 ${list.length} 个` : ''}`

/** 不是这个对话改的那些：按是谁的分组列出来，说不清的放最后 */
function leftText(left: string[], who: (depotFile: string) => string | undefined) {
  const by = new Map<string, string[]>()
  for (const f of left) by.set(who(f) ?? '', [...(by.get(who(f) ?? '') ?? []), f])
  const unknown = by.get('')
  by.delete('')
  return [
    ...[...by].map(([title, list]) => `- 对话「${title}」改过：${some(list)}`),
    ...(unknown ? [`- 不清楚是谁改的（没有对话改过，多半是用户自己打开的）：${some(unknown)}`] : []),
    '要分其中的就写进 files 再调用一次；别的对话的留给它自己分，不清楚的先问用户。',
  ].join('\n')
}

/**
 * 按类型把文件分进各自的新 pending。缺哪类的描述就先不动，列出各类文件让 Agent 补上再调；
 * 从编号的 changelist 分时，挪空了就删掉它（空的 pending 留着只会让人以为还有东西没交）
 */
export async function splitChangelists(
  run: P4Run,
  input: P4SplitInput,
  opts: P4SplitOptions = {},
): Promise<{ ok: boolean; info: string }> {
  const from = (input.from ?? '').trim() || 'default'
  if (from !== 'default' && !/^\d+$/.test(from))
    return { ok: false, info: `from 写 default 或 pending changelist 的编号，不是「${from}」` }
  const files = (input.files ?? []).map((f) => p4Pattern(f.trim())).filter(Boolean)
  const opened = await run(['-ztag', 'opened', '-c', from, ...files])
  // 没有打开的文件时 p4 把「file(s) not opened」写在 stderr、退出码不一定是 0
  const all = parseZtag(opened.out).filter((r) => r.depotFile)
  // 连不上、超时、编号不存在也是一个文件都没有
  const why = all.length ? '' : p4Why(opened.err)
  if (why) return askFailed(why)
  const owner = files.length || !all.length ? undefined : await opts.owner?.()
  // 问不到本地路径的：不挑进文档根（不能因为查不到就漏分），也不当成这个对话的
  const local =
    opts.skipUnder || owner
      ? await localPaths(
          run,
          all.map((r) => r.depotFile),
        )
      : new Map<string, string>()
  if (typeof local === 'string') return askFailed(local)
  const at = (f: string) => local.get(f) ?? ''
  const skipped = new Set(
    all.map((r) => r.depotFile).filter((f) => opts.skipUnder && at(f) && isInside(at(f), opts.skipUnder)),
  )
  const own = (f: string) => !owner || (!!at(f) && owner.mine(at(f)))
  // 改名的一对（老名字标着删除、新名字标着新增）P4 只能放在一起，挪一头另一头跟着走：一起算是谁的，按新名字分类
  const pair = new Map(all.filter((r) => r.movedFile).map((r) => [r.depotFile, r.movedFile]))
  const mine = (f: string) => own(f) || (pair.has(f) && own(pair.get(f)!))
  const recs = all.filter((r) => !skipped.has(r.depotFile) && mine(r.depotFile))
  const left = all.map((r) => r.depotFile).filter((f) => !skipped.has(f) && !mine(f))
  const leftList = left.length ? leftText(left, (f) => (at(f) ? owner?.other(at(f)) : undefined)) : ''
  const leftNote = leftList && `\n${from} 里还有 ${left.length} 个不是这个对话改的，没动：\n${leftList}`
  // 项目外文档没被分：告诉 Agent 它们不该纳管，交给用户决定要不要撤（Agent 自己不 revert）
  const skipNote = skipped.size
    ? `\n项目外文档根 ${opts.skipUnder} 里的 ${skipped.size} 个文件没分、原样留着：${[...skipped].join('、')}。项目外的文档不纳入 P4，这些是之前误 add / edit 的，你不 revert，把这句原样告诉用户，由用户决定要不要撤出 changelist。`
    : ''
  if (!recs.length && left.length)
    return {
      ok: false,
      info: `changelist ${from} 里打开着的 ${left.length} 个文件都不是这个对话改的，没动：\n${leftList}${skipNote}`,
    }
  if (!recs.length && skipped.size)
    return { ok: false, info: `changelist ${from} 里除了项目外的文档没有要分的文件。${skipNote}` }
  if (!recs.length)
    return {
      ok: false,
      info: `changelist ${from} 里没有${files.length ? '这些' : ''}打开的文件${opened.err ? `（p4：${opened.err}）` : ''}。先用 p4 edit / add 把改动纳入，再调用。`,
    }

  const groups = new Map<P4Bucket, string[]>()
  for (const r of recs) {
    const b = p4Bucket((r.action === 'move/delete' && pair.get(r.depotFile)) || r.depotFile)
    groups.set(b, [...(groups.get(b) ?? []), r.depotFile])
  }
  const used = P4_BUCKETS.filter((b) => groups.has(b))
  // 编号的 changelist 本来就只有一类：不用拆，挪来挪去只会换掉用户记住的编号
  const now = () =>
    staleFiles(
      run,
      recs.map((r) => r.depotFile),
    )
  if (from !== 'default' && used.length === 1 && !left.length)
    return { ok: true, info: `changelist ${from} 里只有 [${used[0]}] 的文件，不用拆。${await now()}` }
  const list = used.map((b) => `- [${b}] ${groups.get(b)!.length} 个：${groups.get(b)!.join('、')}`).join('\n')
  const missing = used.filter((b) => !input.descriptions[b]?.trim())
  if (missing.length)
    return {
      ok: false,
      info: `还没动任何文件：缺 ${missing.map((b) => `[${b}]`).join('、')} 的描述。这次要分的文件：\n${list}\n给每一类在 descriptions 里写一句中文描述（25 字以内，不带标签、不写原因、函数名和文件列表）再调用；里面有不属于这次任务的文件就用 files 只列本次的。${leftNote}`,
    }

  // 太长的先退回：一个文件都不动，告诉 Agent 哪几类超了、超了多少
  const long = used
    .map((b) => ({ b, body: describe(b, input.descriptions[b]!).replace(/^\[[^\]]*\]\s*/, '') }))
    .filter((x) => descWidth(x.body) > P4_DESC_MAX)
  if (long.length)
    return {
      ok: false,
      info: `还没动任何文件：描述太长，每类不超过 ${P4_DESC_MAX} 个字（英文、数字算半个）。${long
        .map((x) => `[${x.b}]「${x.body}」约 ${Math.ceil(descWidth(x.body))} 字`)
        .join(
          '；',
        )}。只写一句改了什么（例如「区域表补全 QuestID 列」），不写原因、函数名、步骤和文件列表，改短后再调用。`,
    }

  const done: string[] = []
  for (const b of used) {
    const desc = describe(b, input.descriptions[b]!)
    const made = await run(['change', '-i'], changeSpec(desc))
    const num = /Change (\d+) created/.exec(made.out)?.[1]
    if (!made.ok || !num)
      return {
        ok: false,
        info: [
          ...done,
          `新建 [${b}] changelist 失败：${made.err || made.out || '没有返回编号'}`,
          '没分完的文件还留在原处。',
        ].join('\n'),
      }
    const moved = await run(['reopen', '-c', num, ...groups.get(b)!])
    if (!moved.ok)
      return {
        ok: false,
        info: [
          ...done,
          `已新建 ${num}「${desc}」，但挪文件失败：${moved.err || moved.out}`,
          '没分完的文件还留在原处。',
        ].join('\n'),
      }
    const all = groups.get(b)!
    const left = await notMoved(run, num, all)
    if (!left || left.length) {
      // 一个都没进去：刚建的空 changelist 顺手删掉，不留给用户收拾
      const empty = left?.length === all.length && (await run(['change', '-d', num])).ok
      return {
        ok: false,
        info: [
          ...done,
          left
            ? `[${b}] 有 ${left.length} 个文件没挪进 ${num}${moved.err ? `（p4：${moved.err}）` : ''}：${left.join('、')}`
            : `[${b}] 挪进 ${num}「${desc}」后没能核对：p4 opened 读不出来，用 p4 opened -c ${num} 看一眼实际有哪些文件。`,
          empty ? `空的 ${num} 已经删掉。` : '',
          '没分完的文件还留在原处；看清原因再调用，不要当成已经分好。',
        ]
          .filter(Boolean)
          .join('\n'),
      }
    }
    // 回读描述：服务器字符集不对时中文会变成 ?，提醒 Agent 去改，不悄悄当成功
    const back = await run(['-ztag', 'describe', '-s', num])
    const got = parseZtag(back.out)[0]?.desc?.trim() ?? ''
    const garbled =
      got && got !== desc ? `（回读的描述是「${got}」，和写入的不一样，可能是字符集问题，要改用 p4 change ${num}）` : ''
    done.push(`- ${num}「${desc}」：${groups.get(b)!.length} 个文件${garbled}`)
  }

  let tail = ''
  if (from !== 'default' && (await emptied(run, from))) {
    const del = await run(['change', '-d', from])
    tail = del.ok
      ? `\n原来的 ${from} 已经挪空，已删除。`
      : `\n原来的 ${from} 已经挪空，但没删掉（${del.err || del.out}），可能还有搁置的文件，留给用户处理。`
  }
  const stale = await now()
  // 两个对话都改过的文件没法拆成两份：是自己改过的就分，说一声里面还有谁的
  const both = recs.flatMap((r) => {
    const title = owner?.shared(at(r.depotFile))
    return title ? [`${r.depotFile}（「${title}」）`] : []
  })
  const bothNote = both.length
    ? `\n注意：这几个文件别的对话也改过，一起分进来了：${some(both)}。把这句原样告诉用户。`
    : ''
  return {
    ok: true,
    info: `已按类型分好（没有 submit）：\n${done.join('\n')}${tail}${stale}${bothNote}${skipNote}${leftNote}`,
  }
}

/** 编号的 changelist 挪空了没有；问不到当成没空，不删 */
async function emptied(run: P4Run, change: string) {
  const r = await run(['-ztag', 'opened', '-c', change])
  return r.ok && !parseZtag(r.out).some((x) => x.depotFile)
}

/**
 * 现在还提交不了的文件：不是最新版本的（P4V 里带红三角，工作区落后，要先同步再解决冲突）、同步过还没 resolve 的。
 * Agent 不 sync、不 resolve，只把它们列出来交给用户，不当成功悄悄带过（用户反馈过「最新版本」的问题）
 */
async function staleFiles(run: P4Run, files: string[]) {
  const r = await run(['-ztag', 'fstat', '-T', `depotFile,haveRev,headRev,${UNRESOLVED}`, ...files])
  const recs = parseZtag(r.out)
  const old = recs.filter((x) => x.haveRev && x.headRev && Number(x.haveRev) < Number(x.headRev))
  const list = old.map((x) => `${x.depotFile}（本地 #${x.haveRev}，最新 #${x.headRev}）`).join('、')
  const pend = recs.filter(isUnresolved).map((x) => x.depotFile)
  return [
    old.length
      ? `\n注意：这些文件不是最新版本，提交前要先 sync 并 resolve：${list}。你不 sync，把这句原样告诉用户。`
      : '',
    pend.length ? `\n注意：这些文件还没 resolve：${pend.join('、')}。${RESOLVE_NEXT}。` : '',
  ].join('')
}
