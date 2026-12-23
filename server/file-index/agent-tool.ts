/**
 * find 工具找文件那一半（旧名 file_index）在服务端（设计稿：项目文件索引 第 6 节）：查项目的索引、拼成给 Agent 的文字。
 * 返回默认不超过 4000 字（ADR 0067），超了截断并给 nextOffset；索引没建好时在这里等（最多一分钟），不让 Agent 轮询。
 *
 * 独立分支（worktree）不另建索引（用户 2026-11-23 按推荐定）：查项目目录那份，再在对话自己的目录里现场核对一下在不在
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { FileIndexArgs, FileIndexRun } from '../../shared/host/file-index.ts'
import { projectIndex, statusOf, type ProjectIndex } from './registry.ts'

const BUDGET = 4000
/**
 * 最多等这么久：留出余量，一分钟内一定回（复盘 2026-11-26 P1-8：find 两次在 60 秒左右被 CLI 掐成「The operation timed out」）
 */
const WAIT_MS = 45_000
/** 没找到时整个项目的核对，同一个项目这么久内只做一次（复盘 P1-6：每次没找到都核对 26 万个目录，并发的几次排队到 26 秒） */
const FULL_VERIFY_GAP_MS = 120_000
// 模块状态：缓存，索引 → 上次整份核对的时间（按索引对象记：索引关掉重开就重新算）；丢了只是多核对一次
const lastFullVerify = new WeakMap<object, number>()
/** 等建立时多久查一次：第一次建立时边读边能查，读到了就先回 */
const POLL_MS = 400

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), r()), { once: true })
  })

/** 各个根的建立状态，一行写给 Agent：哪个还在建、读到多少了 */
function buildingNote(idx: ProjectIndex, waitedMs: number) {
  const b = idx.units.filter((u) => u.state === 'building')
  if (!b.length) return ''
  const parts = b.map((u) => {
    const pr = u.progress
    return `${u.spec.source === 'project' ? '项目目录' : u.root.split(path.sep).join('/')}（已读 ${pr?.dirs ?? 0} 个目录、${pr?.files ?? 0} 个文件）`
  })
  return `索引还在建立：${parts.join('；')}，已等 ${Math.round(waitedMs / 1000)} 秒。下面是已经读到的部分，没找到的过一会儿再查，或直接用 rg --files。\n`
}

const OFF = { text: '项目设置里关了文件索引：直接用 rg --files 找', error: true }

/** 按字数预算分页：至少给一条，保证能往下翻 */
function pageOut(items: string[], offset: number, limit: number) {
  const out: string[] = []
  let used = 0
  for (const it of items.slice(offset, offset + limit)) {
    if (out.length && used + it.length + 1 > BUDGET - 300) break
    out.push(it)
    used += it.length + 1
  }
  const next = offset + out.length
  return { out, next: next < items.length ? next : undefined }
}

export function fileIndexRun(opts: {
  projectId: string
  projectPath: string
  workDir: string
  exclude: string[]
}): FileIndexRun {
  const inWorktree = path.resolve(opts.workDir) !== path.resolve(opts.projectPath)
  // 独立分支里：项目目录里的相对路径换到对话目录里核对；不在了的去掉（那边删了或改名了）
  const keep = (p: string) => !inWorktree || path.isAbsolute(p) || existsSync(path.join(opts.workDir, p))
  const missNote = () =>
    [
      opts.exclude.length
        ? `索引不收这些排除目录：${opts.exclude.join('、')}，要找那里的文件直接用 rg --files / ls。`
        : '',
      '刚在面板外批量生成的文件可能还没进索引：先 action=refresh（可以带 dir 只核对那个目录）再查，或直接用 rg --files。',
      inWorktree ? '这个对话在独立分支目录里：这里新建、还没合回的文件不在索引里，直接用 rg --files 找。' : '',
    ]
      .filter(Boolean)
      .join('\n')

  // 对话一开始就把索引拉起来（读回落盘、问文档根和插件目录），第一次查找不用现等这些
  void projectIndex(opts.projectId).catch(() => undefined)

  const run = async (a: FileIndexArgs, signal?: AbortSignal): Promise<{ text: string; error?: boolean }> => {
    const t0 = Date.now()
    const got = await projectIndex(opts.projectId)
    if (!got) return OFF
    let idx = got
    const limit = Math.min(Math.max(Math.floor(a.limit ?? 50), 1), 500)
    const offset = Math.max(Math.floor(a.offset ?? 0), 0)

    if (a.action === 'status') return { text: JSON.stringify(await statusOf(opts.projectId)) }
    if (a.action === 'rebuild') {
      void idx.rebuild()
      return { text: '已开始整份重建：期间 action=file / list 会等它建好再回答（最多一分钟）。' }
    }
    if (a.action === 'refresh') {
      if (!(await idx.ready(WAIT_MS)))
        return { text: `${buildingNote(idx, Date.now() - t0)}第一次建立还没完成，建好后就是最新的，不用 refresh。` }
      const r = await idx.refresh(a.dir)
      if ('watched' in r && r.watched && !r.checked)
        return { text: '系统文件通知一直在盯，增删和改名已经同步进索引，不用核对：直接 action=file / list 查。' }
      return { text: `核对了 ${r.checked} 个目录：新增 ${r.added} 个文件，删掉 ${r.removed} 个。` }
    }

    if (a.action === 'list') {
      await idx.ready(WAIT_MS)
      const partial = buildingNote(idx, Date.now() - t0)
      const r = await idx.list(a.dir ?? '', { recursive: a.recursive, ext: a.ext })
      if (!r)
        return {
          text: `索引里没有目录「${a.dir}」：不存在，或在排除目录里（${opts.exclude.join('、')}）。要看排除目录直接用 ls。`,
          error: true,
        }
      const items = [...r.dirs.map((d) => `${d}/`), ...r.files].filter((p) => keep(p.replace(/\/$/, '')))
      const { out, next } = pageOut(items, offset, limit)
      const head = `${a.dir || '项目根'}：${r.dirs.length} 个子目录、${r.files.length} 个文件${a.recursive ? '（整棵子树）' : ''}`
      return {
        text: [partial + head, ...out, next !== undefined ? `……还有，nextOffset=${next}` : '']
          .filter(Boolean)
          .join('\n'),
      }
    }

    // find
    const q = (a.query ?? '').trim()
    if (!q && !a.ext?.length) return { text: 'action=file 要给 query（文件名里的词）或 ext', error: true }
    const search = () =>
      idx
        .find(q, { under: a.under, ext: a.ext, dirs: a.dirs, cap: offset + limit + 500 })
        .map((h) => h.path)
        .filter(keep)
    // 还在建立时边等边查：项目目录建好且找到了就回，全都建好了也回；最多等一分钟（ADR 0067 第 5 节，不让 Agent 轮询）
    let hits = search()
    while (idx.building && Date.now() - t0 < WAIT_MS && !signal?.aborted) {
      const projectReady = idx.units.every((u) => u.spec.source !== 'project' || u.state !== 'building')
      if (hits.length && projectReady) break
      await sleep(POLL_MS, signal)
      // 等的时候项目设置改了：手里这份已经停在半路，等满时间也不会好，换成新的那份接着等
      if (idx.closed) {
        const next = await projectIndex(opts.projectId)
        if (!next) return OFF
        idx = next
      }
      hits = search()
    }
    // 建好了还是没找到：先按目录核对一遍（只 stat 目录）再查，刚在面板外生成的文件也能找到。
    // 给了 under 只核对那几个目录；整个项目的核对同一个项目两分钟内只做一次
    let verified = ''
    const dirs = (a.under ?? []).map((u) => u.replace(/[\\/]+$/, '')).filter(Boolean)
    const fullOk = Date.now() - (lastFullVerify.get(idx) ?? 0) > FULL_VERIFY_GAP_MS
    if (!hits.length && !idx.building && !signal?.aborted && (dirs.length || fullOk)) {
      const left = Math.max(WAIT_MS - (Date.now() - t0), 1000)
      // 等核对的计时器用完要撤掉：不然每次没找到都留一个一分钟的计时器
      const stop = new AbortController()
      signal?.addEventListener('abort', () => stop.abort(), { once: true })
      if (!dirs.length) lastFullVerify.set(idx, Date.now())
      const verify = dirs.length
        ? Promise.all(dirs.map((d) => idx.refresh(d))).then((rs) =>
            rs.reduce((x, y) => ({
              checked: x.checked + y.checked,
              added: x.added + y.added,
              removed: x.removed + y.removed,
            })),
          )
        : idx.refresh()
      const r = await Promise.race([verify, sleep(left, stop.signal).then(() => undefined)])
      stop.abort()
      if (r) {
        hits = search()
        if (r.checked)
          verified = `（已按目录核对一遍：${r.checked} 个目录，新增 ${r.added}、删掉 ${r.removed} 个文件）\n`
      }
    }
    const partial = buildingNote(idx, Date.now() - t0) + verified
    // 带空格的多个词：文件名里一般没有空格，多半是代码里的名字（复盘 P1-6：几次多词查询都落空）
    const words = /\s/.test(q)
      ? '查询里有空格：文件名一般不带空格，要找代码里的类、函数用 find action=symbol；找文件就只写文件名里的一个词。\n'
      : ''
    if (!hits.length) return { text: `${partial}没找到「${q}」。\n${words}${missNote()}` }
    const { out, next } = pageOut(hits, offset, limit)
    const total = hits.length >= offset + limit + 500 ? `${hits.length}+` : String(hits.length)
    return {
      text: [
        `${partial}找到 ${total} 个，第 ${offset + 1}–${offset + out.length} 个（项目里的是相对项目根的路径）：`,
        ...out,
        next !== undefined ? `……还有，nextOffset=${next}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }

  // 出什么错都回一句话：Agent 那边看到「没有输出」不知道该怎么办
  return async (a, signal) => {
    try {
      return await run(a, signal)
    } catch (e) {
      return { text: `查文件索引出错：${(e as Error).message}。先用 rg --files 找。`, error: true }
    }
  }
}
