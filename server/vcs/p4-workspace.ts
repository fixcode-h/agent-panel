/**
 * P4：一个目录属于哪个工作区（client）。
 *
 * p4 只看当前目录往上的 P4CONFIG 和全局的 P4CLIENT，都没有时拿**机器名**当工作区名：目录明明是某个工作区的根，
 * 没放 p4config.txt 就报「Client '机器名' unknown」（用户 2026-12-23 报的 cherry-pick：第二个目标目录没有 p4config.txt，
 * 一直搬不过去）；全局 P4CLIENT 指着别的工作区时更糟，changelist 会建到别的工作区里。
 * 所以要在「别的目录」里跑 p4 时先用这里认工作区：p4 自己认出来的根目录包含这个目录就照用；
 * 不包含（或工作区不存在）就从这个用户名下的工作区里按根目录找。认出来以后每条命令都带上 -c：
 * 搬到一半有人（或面板自己）在上级目录放了 P4 配置文件，也不会换到别的工作区去。
 */
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { isInside, norm } from '../../shared/doc-root.ts'
import { clip } from '../../shared/text.ts'
import { parseZtag, type P4Run } from '../p4-split.ts'
import { p4Esc } from './p4-path.ts'

export interface P4Workspace {
  client: string
  /**
   * 这个目录在工作区根目录下的写法：p4 按字面比根目录，经目录联接、短文件名写的路径会被它拒绝
   * （「is not under client's root」），给 p4 的文件路径都从这里拼
   */
  dir: string
  /** 在这个工作区里跑 p4（命令前面会带上 -c 和借来的连接设置） */
  run: P4Run
  /**
   * p4 自己没认出来、按根目录找到的才有：root 是工作区的根目录，settings 是在那里跑 p4 要用的设置
   * （P4CLIENT，加上从来源目录借来的服务器、用户名）。照它建 P4 配置文件（./p4-config-file.ts）。
   * closer 是根目录更具体、但限定了别的机器的工作区：多半没事，换过电脑名时才是它，要告诉用户
   */
  found?: { root: string; settings: Record<string, string>; closer?: string }
}

type Rec = Record<string, string>

/** p4 info 里「没有这个用户 / 工作区」时的占位 */
const UNKNOWN = '*unknown*'

const real = (p: string) => {
  try {
    // native：Windows 的 8.3 短文件名、subst 盘也还原成真实路径
    return realpathSync.native(p)
  } catch {
    return p
  }
}

/** dir 在 root 下面的写法，不在里面就是空串：先按字面比，对不上再按真实路径比（目录联接、短文件名） */
function under(root: string, dir: string) {
  if (isInside(dir, root)) return dir
  const [d, r] = [real(dir), real(root)]
  return isInside(d, r) ? path.join(root, path.relative(r, d)) : ''
}

/** 根目录有多具体。末尾多写的斜杠不算：P4 原样存着，同一个目录的两个工作区会被比出「更具体」的那个 */
const depth = (root: string) => norm(root).length

/** 工作区的几个根目录里包着 dir 的那个，没有就是空串（AltRoots 最多两个） */
function rootOver(c: Rec, dir: string) {
  const roots = [c.Root, c.AltRoots0, c.AltRoots1].filter((r): r is string => !!r && r !== 'null')
  return roots.filter((r) => under(r, dir)).sort((a, b) => depth(b) - depth(a))[0] ?? ''
}

/** 不是 unicode 模式的服务器上，p4 按系统代码页输出路径和工作区名，中文按 UTF-8 读出来是乱码：比不了，也传不回给 p4 */
const garbled = (s: string | undefined) => !!s?.includes('\uFFFD')

/** 连接设置对应的全局选项 */
const FLAGS: Record<string, string> = { P4PORT: '-p', P4USER: '-u', P4CHARSET: '-C', P4CLIENT: '-c' } // 模块状态：常量，加载后不改

/** 把 P4 设置写成全局选项（-p … -c …） */
export const optionsOf = (settings: Record<string, string>) =>
  Object.keys(FLAGS).flatMap((k) => (settings[k] ? [FLAGS[k]!, settings[k]] : []))

/** 每条命令前面都加上全局选项（全局选项必须写在命令名前面） */
const withOptions =
  (run: P4Run, opts: string[]): P4Run =>
  (args, stdin) =>
    run([...opts, ...args], stdin)

const infoOf = async (run: P4Run) => {
  const r = await run(['-ztag', 'info'])
  return { rec: parseZtag(r.out)[0] ?? ({} as Rec), err: r.ok ? '' : r.err }
}

interface Search {
  /** 能用的工作区：只剩一个才算找到 */
  hits: { client: string; root: string }[]
  /** 根目录对得上、但限定了别的机器的 */
  elsewhere: { client: string; host: string; root: string }[]
  /** 根目录读出来是乱码、没法比的有几个 */
  garbled: number
  err: string
}

/** 从这个用户名下的工作区里按根目录找：根目录越长越具体；同一个根目录有几个时，写明了这台机器的优先 */
async function byRoot(run: P4Run, info: Rec, dir: string): Promise<Search> {
  const user = info.userName && info.userName !== UNKNOWN ? ['-u', info.userName] : ['--me']
  const r = await run(['-ztag', 'clients', ...user])
  const host = (info.clientHost ?? '').toLowerCase()
  const all = parseZtag(r.out).filter((c) => c.client)
  const over = all.map((c) => ({ client: c.client!, host: c.Host ?? '', root: rootOver(c, dir) })).filter((c) => c.root)
  // 限定了别的机器的，p4 在这里不让用
  const mine = over.filter((c) => !c.host || !host || c.host.toLowerCase() === host)
  const longest = Math.max(0, ...mine.map((c) => depth(c.root)))
  const near = mine.filter((c) => depth(c.root) === longest)
  const exact = near.filter((c) => c.host)
  return {
    hits: (exact.length ? exact : near).map((c) => ({ client: c.client, root: c.root })),
    elsewhere: over.filter((c) => !mine.includes(c)),
    garbled: all.filter((c) => garbled(c.Root)).length,
    err: r.ok ? '' : r.err,
  }
}

/** p4 自己认出的工作区管不管 dir：管就返回 dir 在它根目录下的写法，不管（或工作区不存在）返回空串 */
async function ownDir(run: P4Run, rec: Rec, dir: string) {
  const { clientName: client, clientRoot: root } = rec
  if (!client || client === UNKNOWN || !root) return ''
  // 根目录是 null 的工作区能放在任何盘上，p4 不按根目录限制
  if (root === 'null') return dir
  if (!garbled(root)) return under(root, dir)
  // 乱码比不出来，问 p4 自己。不管这个目录时退出码也可能是 0，只看它说了什么；没映射到（not in client view）也算在里面
  const r = await run(['where', path.join(p4Esc(dir), '...')])
  return /is not under client's root/i.test(`${r.out}\n${r.err}`) ? '' : dir
}

/** 工作区名写成 P4CLIENT 设置；乱码的不写，写了 p4 反而找不到（照它自己认出来的跑） */
const clientSetting = (client: string): Record<string, string> => (garbled(client) ? {} : { P4CLIENT: client })

/** `p4 set` 输出里一项的值；老版本的 p4 不认 -q，值后面会带「(set)」「(config '…')」这样的来源 */
export const setValue = (out: string, key: string) =>
  new RegExp(`^${key}=(.+?)(?:\\s+\\((?:set|config|enviro|env|noconfig)\\b.*)?$`, 'm').exec(out)?.[1]?.trim() ?? ''

/**
 * 另一个目录（来源项目）的 p4 连接设置。目标目录没有 P4 配置时连服务器地址、用户名也可能没有，
 * 同一个用户的两个工作区用的是同一台服务器。`p4 set` 里可能有密码（P4PASSWD），只取这三项、别的不看也不外传
 */
async function connectionOf(run: P4Run): Promise<Record<string, string>> {
  const out = (await run(['set', '-q'])).out
  const got: Record<string, string> = {}
  for (const key of ['P4PORT', 'P4USER', 'P4CHARSET']) {
    const value = setValue(out, key)
    if (value) got[key] = value
  }
  return got
}

/**
 * 认出 dir 属于哪个 P4 工作区，返回能在里面跑命令的 run；认不出时说清楚原因和怎么办。
 * from 是「一定连得上 P4」的另一个目录（来源项目）：dir 自己的设置连不上、或那个用户名下没有时，借它的服务器和用户名再找一次
 */
export async function p4WorkspaceOf(
  dir: string,
  p4: (cwd: string) => P4Run,
  from?: string,
): Promise<P4Workspace | { error: string }> {
  const own = p4(dir)
  const info = await infoOf(own)
  const client = info.rec.clientName ?? ''
  const root = info.rec.clientRoot ?? ''
  // info 没给出工作区名（很旧的 p4）时照原样跑，由 p4 自己报错
  if (!info.err && !client) return { client, dir, run: own }
  const mine = info.err ? '' : await ownDir(own, info.rec, dir)
  if (mine) return { client, dir: mine, run: withOptions(own, optionsOf(clientSetting(client))) }

  const tries: Search[] = []
  const search = async (run: P4Run, rec: Rec, borrowed: Record<string, string> = {}) => {
    const s = await byRoot(run, rec, dir)
    tries.push(s)
    if (s.hits.length !== 1 || garbled(s.hits[0]!.client)) return undefined
    const { client: name, root: at } = s.hits[0]!
    const settings = { ...borrowed, P4CLIENT: name }
    const closer = s.elsewhere.filter((c) => depth(c.root) > depth(at)).map((c) => `${c.client}（${c.host}）`)
    return {
      client: name,
      dir: under(at, dir),
      run: withOptions(own, optionsOf(settings)),
      found: { root: at, settings, ...(closer.length ? { closer: closer.join('、') } : {}) },
    } satisfies P4Workspace
  }
  let user = info.rec.userName ?? ''
  let err = info.err
  if (!err) {
    const hit = await search(own, info.rec)
    if (hit) return hit
  }
  const borrowed = from && !tries.some((s) => s.hits.length) ? await connectionOf(p4(from)) : {}
  if (Object.keys(borrowed).length) {
    const run = withOptions(own, optionsOf(borrowed))
    const there = await infoOf(run)
    if (!there.err) {
      err = ''
      user = there.rec.userName || user
      // 只缺服务器地址、P4CLIENT 已经写对了的（例如分不清时用户照提示写的）：连上以后先认它，不再按根目录找
      const at = await ownDir(run, there.rec, dir)
      if (at) {
        const settings = { ...borrowed, ...clientSetting(there.rec.clientName!) }
        const base = there.rec.clientRoot!
        return {
          client: there.rec.clientName!,
          dir: at,
          run: withOptions(own, optionsOf(settings)),
          found: { root: isInside(at, base) ? base : at, settings },
        }
      }
      const hit = await search(run, there.rec, borrowed)
      if (hit) return hit
    }
  }
  return { error: whyNot(dir, { client, root, user, err }, tries) }
}

/** p4 的报错常常分几行（第一行只有「Perforce client error:」），合成一行、不要太长 */
const oneLine = (err: string) => clip(err, 300, { oneLine: true })

/** 没认出工作区时给用户和 Agent 看的话：p4 在这里用的是什么、按根目录找到了什么、怎么办 */
function whyNot(dir: string, own: { client: string; root: string; user: string; err: string }, tries: Search[]) {
  const many = tries.flatMap((s) => s.hits.map((h) => h.client))
  const fix = '在这个目录里放一个 p4config.txt，写上 P4CLIENT=工作区名（文件名按你们的 P4CONFIG 设置）'
  if (many.length === 1)
    return `${dir} 在一个 P4 工作区的根目录里，但它的名字读出来是乱码（${many[0]}，P4 服务器按系统代码页输出中文），面板没法指定用它，也没有建 p4config.txt。请用户在 P4V 里看一下工作区名，再${fix}，用系统默认编码（ANSI）保存，然后重新搬。`
  if (many.length)
    return `${dir} 同时在 ${many.length} 个 P4 工作区的根目录里：${many.join('、')}，分不清该用哪个，面板没有自己建 p4config.txt。问用户用哪个，再${fix}，然后重新搬。`
  const failed = own.err || tries.at(-1)?.err
  if (failed) return `在 ${dir} 里问 P4 失败：${oneLine(failed)}`
  const now =
    own.client && own.root && own.client !== UNKNOWN
      ? `p4 在这里用的是工作区「${own.client}」，它的根目录是 ${own.root}，不包含这个目录`
      : '这个目录没有 P4 配置，p4 不知道该用哪个工作区'
  // 借来源的连接又找过一遍时，同一个会出现两次
  const other = [...new Map(tries.flatMap((s) => s.elsewhere).map((c) => [c.client, c])).values()]
  const who = own.user && own.user !== UNKNOWN ? `用户 ${own.user} ` : '当前用户'
  const odd = Math.max(0, ...tries.map((s) => s.garbled))
  const away = other.length
    ? `；根目录对得上的只能在别的机器上用：${other.map((c) => `${c.client}（${c.host}）`).join('、')}`
    : `；${who}名下也没有根目录包含它的工作区${odd ? `（有 ${odd} 个的根目录读出来是乱码，没法比）` : ''}`
  return `${dir} 对应不到 P4 工作区：${now}${away}。请用户看一下目录写得对不对；对的话先在 P4V 里给它建好工作区，或者${fix}。`
}
