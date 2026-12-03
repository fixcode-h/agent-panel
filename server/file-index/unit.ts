/**
 * 一份文件索引（一个根目录 + 一套规则）：建、读回、增量（面板自己写的 touch、系统通知、核对）、查询、落盘。
 * 几个项目共用同一个根（同一个引擎目录、同一个文档根）时共用一份。按项目管理在 registry.ts
 */
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { NameTable, type FindHit, type FindOpts, type TableDelta } from '../../shared/file-index/table.ts'
import { ruleKey, skipDir, skipRule, type SkipRule } from '../../shared/file-index/rules.ts'
import type { FileIndexRootStatus, FileIndexState, FileIndexWatch } from '../../shared/file-index/types.ts'
import { detectVcs } from '../vcs/detect.ts'
import { log } from '../log.ts'
import { dropIndex, indexKey, loadIndex, saveIndex, type IndexHead } from './store.ts'
import { gitCheckIgnore, gitIgnored, trackedFiles } from './vcs.ts'
import { joinRel, readLevel, readTree, verifyTree, type ExtraSkip } from './walk.ts'
import { watchOn, watchTree, type TreeWatch } from './watch.ts'

export interface UnitSpec {
  root: string
  /** project / doc / extra / plugin:<id> */
  source: string
  exclude: string[]
  vcsOnly: boolean
  watch: FileIndexWatch
}

/** 有增删后多久写一次盘 */
const SAVE_DELAY_MS = 30_000
/**
 * 系统通知溢出（编译、sync、编辑器开着时 Intermediate / Saved 一直在写，Windows 的通知缓冲很快就满）后
 * 等这么久没有新的溢出再整体核对；两次整体核对之间至少隔上次耗时的这么多倍。
 * 以前每溢出一次就马上整体核对：大项目一次核对几十秒到几分钟，核对完下一次溢出又来了，侧栏一直「正在核对」（用户 2026-11-27）
 */
const LOST_QUIET_MS = 30_000
const LOST_GAP_TIMES = 5

const rulesOf = (spec: UnitSpec) => ruleKey(spec.exclude, spec.vcsOnly ? 'vcs' : 'disk')
/** 不用建出来就知道它的键（几个项目共用同一个根时，第二个项目不再新建一份） */
export const unitKey = (spec: UnitSpec) => indexKey(path.resolve(spec.root), rulesOf(spec))

export type DeltaListener = (d: TableDelta, by: string) => void

/** Windows、macOS 的文件系统默认不分大小写 */
const CI = process.platform === 'win32' || process.platform === 'darwin'

export class IndexUnit {
  readonly key: string
  readonly root: string
  readonly rules: string
  private rule: SkipRule
  table = new NameTable()
  state: FileIndexState = 'building'
  vcs: 'git' | 'p4' | 'svn' | 'none' = 'none'
  error?: string
  bytes = 0
  builtAt?: number
  buildMs?: number
  changedAt?: number
  verifiedAt?: number
  lastBy?: string
  progress?: { dirs: number; files: number; expect?: number }
  private ignored?: Set<string>
  private watcher?: TreeWatch
  /** 通知溢出后排着的那次整体核对 */
  private lostTimer?: ReturnType<typeof setTimeout>
  private first: Promise<void>
  private running?: Promise<unknown>
  /** 系统通知交来的、还在重读的那批目录 */
  private pending: Promise<void> = Promise.resolve()
  /** 正在跑的整体核对（同时再要核对就等这一次） */
  private whole?: Promise<{ checked: number; added: number; removed: number }>
  /** 上次整体核对用了多久：定时核对按它拉开间隔，大目录不会一次接一次地核对 */
  verifyMs?: number
  private saveTimer?: ReturnType<typeof setTimeout>
  private listeners = new Set<DeltaListener>()
  private onStatus: () => void

  readonly spec: UnitSpec
  /** gate：先等它再开始（外部大目录等项目自己的建好再建，两份同时建内存和磁盘都吃紧） */
  constructor(spec: UnitSpec, onStatus: () => void, gate?: Promise<unknown>) {
    this.spec = spec
    this.root = path.resolve(spec.root)
    this.rules = rulesOf(spec)
    this.key = indexKey(this.root, this.rules)
    this.rule = skipRule(spec.exclude, CI)
    this.onStatus = onStatus
    this.first = gate ? gate.catch(() => undefined).then(() => this.open()) : this.open()
  }

  /** 第一次可查（读回落盘或第一次建好）；timeoutMs 到了还没好返回 false */
  async ready(timeoutMs = Infinity): Promise<boolean> {
    if (this.state !== 'building') return true
    if (!Number.isFinite(timeoutMs)) {
      await this.first
      return true
    }
    let t: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((r) => (t = setTimeout(() => r(false), timeoutMs)))
    const ok = await Promise.race([this.first.then(() => true), late])
    clearTimeout(t)
    return ok
  }

  status(): FileIndexRootStatus {
    const size = this.table.size
    return {
      key: this.key,
      root: this.root.split(path.sep).join('/'),
      source: this.spec.source,
      vcs: this.vcs,
      state: this.state,
      files: size.files,
      dirs: size.dirs,
      bytes: this.bytes,
      ...((this.state === 'building' || this.state === 'verifying') && this.progress
        ? { progress: this.progress }
        : {}),
      ...(this.builtAt ? { builtAt: this.builtAt } : {}),
      ...(this.buildMs !== undefined ? { buildMs: this.buildMs } : {}),
      ...(this.changedAt ? { changedAt: this.changedAt } : {}),
      ...(this.verifiedAt ? { verifiedAt: this.verifiedAt } : {}),
      ...(this.lastBy ? { lastBy: this.lastBy } : {}),
      watching: this.watcher ? 'system' : 'none',
      ...(this.error ? { error: this.error } : {}),
    }
  }

  onDelta(cb: DeltaListener) {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  // ---------- 生命周期 ----------

  private async open() {
    const st = await stat(this.root).catch(() => null)
    if (!st?.isDirectory()) {
      this.fail(`目录不存在或读不到：${this.root}`)
      return
    }
    this.vcs = (await detectVcs(this.root).catch(() => ({ vcs: 'none' as const }))).vcs
    const saved = await loadIndex(this.key, { root: this.root, rules: this.rules }).catch(() => undefined)
    if (saved) {
      this.table = saved.table
      this.bytes = saved.bytes
      this.applyHead(saved.head)
      this.state = 'ready'
      this.startWatch()
      this.onStatus()
      // 读回来的可能是几天前的：后台核对一遍（核对期间照常回答）
      void this.verify({ by: 'verify' })
      return
    }
    await this.build()
  }

  private applyHead(h: IndexHead) {
    this.builtAt = h.builtAt
    this.buildMs = h.buildMs
    this.changedAt = h.changedAt
    this.verifiedAt = h.verifiedAt
  }

  private fail(why: string) {
    this.state = 'error'
    this.error = why
    this.onStatus()
  }

  /** 全量建（设计稿 5.5）：另建一份，建好原子换上；建的时候旧的照常回答 */
  build(): Promise<void> {
    const run = (async () => {
      const t0 = Date.now()
      // 第一次建（手里没有能用的）直接往当前表里读：边读边能查，建立中查找也能先回读到的部分；
      // 已经有能用的就另建一份、建好再换上，建的时候旧的照常回答
      const firstTime = this.state !== 'ready' && this.state !== 'verifying'
      const fresh = firstTime ? (this.table = new NameTable()) : new NameTable()
      const expect = this.table.size.dirs || undefined
      if (firstTime) this.state = 'building'
      this.progress = { dirs: 0, files: 0, ...(expect ? { expect } : {}) }
      this.onStatus()
      try {
        if (this.spec.vcsOnly && (this.vcs === 'git' || this.vcs === 'p4')) await this.buildTracked(fresh)
        else {
          this.ignored = this.vcs === 'git' ? await gitIgnored(this.root).catch(() => undefined) : undefined
          let last = 0
          await readTree(fresh, this.root, this.rule, {
            noDelta: true,
            extra: this.extraSkip(),
            onProgress: (dirs, files) => {
              this.progress = { dirs, files, ...(expect ? { expect } : {}) }
              if (Date.now() - last > 300) {
                last = Date.now()
                this.onStatus()
              }
            },
          })
        }
      } catch (e) {
        this.fail(`建索引出错：${(e as Error).message}`)
        return
      }
      this.table = fresh
      this.builtAt = this.verifiedAt = this.changedAt = Date.now()
      this.buildMs = Date.now() - t0
      this.state = 'ready'
      this.error = undefined
      this.progress = undefined
      this.lastBy = 'build'
      log.info('file-index', `建好文件索引 ${this.root}`, { ...this.table.size, ms: this.buildMs })
      this.startWatch()
      await this.save()
      this.onStatus()
    })()
    this.running = run
    return run
  }

  /** 「只收版本管理里的」：按 ls-files / p4 have 的清单建（目录修改时间记 0，核对时按版本管理重新取） */
  private async buildTracked(t: NameTable) {
    const files = await trackedFiles(this.root, this.vcs)
    if (!files) throw new Error(this.vcs === 'p4' ? 'p4 have 没有成功（连不上服务器？）' : 'git ls-files 没有成功')
    const byDir = new Map<string, { files: string[]; subdirs: Set<string> }>()
    const ensure = (rel: string) => {
      let d = byDir.get(rel)
      if (!d) {
        d = { files: [], subdirs: new Set() }
        byDir.set(rel, d)
        if (rel) {
          const cut = rel.lastIndexOf('/')
          ensure(cut >= 0 ? rel.slice(0, cut) : '').subdirs.add(rel.slice(cut + 1))
        }
      }
      return d
    }
    ensure('')
    for (const f of files) {
      const cut = f.lastIndexOf('/')
      const dir = cut >= 0 ? f.slice(0, cut) : ''
      // 排除目录照样生效（版本管理里提交了 Binaries 的项目也不收它）
      if (dir && dir.split('/').some((seg, i, a) => skipDir(this.rule, seg, a.slice(0, i + 1).join('/')))) continue
      ensure(dir).files.push(f.slice(cut + 1))
    }
    for (const [rel, d] of byDir) t.setDir(rel, 0, d.files, [...d.subdirs])
  }

  private extraSkip(): ExtraSkip | undefined {
    const ign = this.ignored
    if (!ign?.size) return undefined
    return (rel, isDir) => ign.has(isDir ? `${rel}/` : rel)
  }

  private startWatch() {
    if (this.watcher || !watchOn(this.spec.watch)) return
    this.watcher = watchTree(
      this.root,
      (dirs) => {
        // 记下正在同步的这批：「增量更新」等它落定再回答
        const p = this.pending.then(() => this.refreshDirs([...dirs], 'watch')).catch(() => {})
        this.pending = p
      },
      (why, dead) => {
        // 监听断了（目录被删、句柄出错）：核对完重新盯上，不然之后的改动一直收不到、状态还写着在盯
        if (dead) {
          log.warn('file-index', `监听断了，核对后重新盯：${this.root}`, why)
          this.watcher?.close()
          this.watcher = undefined
        }
        this.verifyLater()
      },
      (rel) => this.skipped(rel),
    )
    if (this.watcher) this.onStatus()
  }

  /** 通知漏了（溢出）或监听断了：等安静下来再整体核对一次，溢出一阵只核对一次（理由见 LOST_QUIET_MS） */
  private verifyLater() {
    if (this.lostTimer) clearTimeout(this.lostTimer)
    const since = Date.now() - (this.verifiedAt ?? 0)
    const wait = Math.max(LOST_QUIET_MS, (this.verifyMs ?? 0) * LOST_GAP_TIMES - since)
    this.lostTimer = setTimeout(() => {
      this.lostTimer = undefined
      void this.verify({ by: 'verify' }).finally(() => this.startWatch())
    }, wait)
    this.lostTimer.unref?.()
  }

  /** 路径落在排除目录里（任意一层） */
  private skipped(rel: string) {
    const segs = rel.split('/')
    for (let i = 0; i < segs.length - 1; i++)
      if (skipDir(this.rule, segs[i], segs.slice(0, i + 1).join('/'))) return true
    return false
  }

  close() {
    this.watcher?.close()
    this.watcher = undefined
    if (this.lostTimer) clearTimeout(this.lostTimer)
    this.lostTimer = undefined
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
      void this.save()
    }
  }

  async drop() {
    this.close()
    this.table = new NameTable()
    this.bytes = 0
    await dropIndex(this.key)
  }

  // ---------- 增量 ----------

  /** 一批目录重读（系统通知、面板自己写了文件）；不在表里的往上找到在表里的那层再读 */
  async refreshDirs(rels: string[], by: string) {
    if (this.state === 'building' || this.state === 'error') return
    if (this.spec.vcsOnly && this.vcs !== 'none' && this.vcs !== 'svn') return
    const start = new Set<string>()
    for (const r0 of rels) {
      let r = r0.replace(/^\/+|\/+$/g, '')
      if (this.skipped(`${r}/x`)) continue
      while (r && !this.table.dir(r)) r = r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : ''
      start.add(r)
    }
    if (!start.size) return
    const delta = await readTree(this.table, this.root, this.rule, { start: [...start], extra: this.extraSkip() })
    await this.settle(delta, by)
  }

  /** 面板 / Agent / 插件写了这些文件（绝对路径或相对根目录）：同步重读所在目录，返回时索引已经是新的 */
  async touch(paths: string[], by: string) {
    const rels: string[] = []
    for (const p of paths) {
      const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(this.root, p)
      const rel = path.relative(this.root, abs)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      const r = rel.split(path.sep).join('/')
      rels.push(r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : '')
    }
    if (rels.length) await this.refreshDirs(rels, by)
  }

  /**
   * 「增量更新」/ Agent 的 refresh（不带目录）：系统通知在盯、也没漏通知时，增删改名已经随通知同步进来了，
   * 不再把几十万个目录挨个核对一遍（用户 2026-12-03：增量更新只同步增删）；没在盯或通知漏了才按目录核对
   */
  async catchUp(by: string): Promise<{ checked: number; added: number; removed: number; watched?: boolean }> {
    if (this.watcher && !this.lostTimer && this.state === 'ready') {
      await this.pending
      return { checked: 0, added: 0, removed: 0, watched: true }
    }
    if (this.lostTimer) {
      clearTimeout(this.lostTimer)
      this.lostTimer = undefined
      const r = await this.verify({ by })
      this.startWatch()
      return r
    }
    return this.verify({ by })
  }

  /** 目录核对（设计稿 5.4）；under 给了只核对这棵子树（按文件夹取时现场核对用） */
  verify(opts: {
    under?: string
    by: string
    limit?: number
  }): Promise<{ checked: number; added: number; removed: number }> {
    // 整体核对正在跑就等那一次：定时、Agent 没找到、监听出错可能同时要核对，几十万个目录的根叠着跑几遍，
    // 磁盘和内存都翻倍，状态也会被先跑完的那次改回「就绪」、后跑的还在核对（用户 2026-11-23 看到两处状态对不上）
    if (!opts.under && this.whole) return this.whole
    const run = (async () => {
      if (this.state === 'building' || this.state === 'error') return { checked: 0, added: 0, removed: 0 }
      if (this.spec.vcsOnly && (this.vcs === 'git' || this.vcs === 'p4')) {
        await this.build()
        return { checked: this.table.size.dirs, added: 0, removed: 0 }
      }
      const whole = !opts.under
      const t0 = Date.now()
      if (whole) {
        this.state = 'verifying'
        this.progress = { dirs: 0, files: 0, expect: this.table.size.dirs }
        this.onStatus()
      }
      try {
        // 以前 P4 项目每次整体核对前先跑 p4 changes ...#have 看有没有 sync 过、sync 过就把全部目录重读一遍：
        // 两百万文件的工作区这条命令要等到超时（还和别的 p4 排队），进度一直停在 0；sync 增删文件本来就会改目录的
        // 修改时间，按目录核对就能补上，不用版本管理再问一遍（用户 2026-12-03）
        let last = 0
        const r = await verifyTree(this.table, this.root, this.rule, {
          under: opts.under,
          extra: this.extraSkip(),
          limit: opts.limit,
          // 整体核对报进度：大目录核对要几十秒，侧栏和状态卡画百分比，不再只转圈
          onProgress: whole
            ? (done, total) => {
                this.progress = { dirs: done, files: 0, expect: total }
                if (Date.now() - last > 300) {
                  last = Date.now()
                  this.onStatus()
                }
              }
            : undefined,
        })
        await this.settle(r, opts.by)
        return { checked: r.checked, added: r.added.length, removed: r.removed.length }
      } finally {
        // 出错也要回到「就绪」：不然状态一直停在核对中，侧栏一直转
        if (whole) {
          this.verifiedAt = Date.now()
          this.verifyMs = Date.now() - t0
          if (this.state === 'verifying') {
            this.state = 'ready'
            this.progress = undefined
          }
          this.onStatus()
        }
      }
    })()
    if (!opts.under) {
      this.running = run
      this.whole = run
      void run.then(
        () => (this.whole = undefined),
        () => (this.whole = undefined),
      )
    }
    return run
  }

  /** 增删落定：Git 里新出现的被忽略的文件去掉、通知订阅方、排写盘 */
  private async settle(delta: TableDelta, by: string) {
    if (this.vcs === 'git' && delta.added.length && !this.spec.vcsOnly) {
      const ign = await gitCheckIgnore(this.root, delta.added).catch(() => new Set<string>())
      if (ign.size) {
        this.ignored ??= new Set()
        for (const f of ign) this.ignored.add(f)
        const dirs = new Set([...ign].map((f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '')))
        for (const d of dirs) {
          const lv = await readLevel(this.root, d, this.rule, this.extraSkip())
          if (lv) this.table.setDir(d, lv.mtime, lv.files, lv.subdirs)
        }
        delta = { added: delta.added.filter((f) => !ign.has(f)), removed: delta.removed }
      }
    }
    if (!delta.added.length && !delta.removed.length) return
    this.changedAt = Date.now()
    this.lastBy = by
    for (const cb of this.listeners) {
      try {
        cb(delta, by)
      } catch (e) {
        log.warn('file-index', '索引变化的订阅方出错', e)
      }
    }
    this.scheduleSave()
    this.onStatus()
  }

  private scheduleSave() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.save()
    }, SAVE_DELAY_MS)
    this.saveTimer.unref?.()
  }

  private async save() {
    if (this.state === 'error') return
    const size = this.table.size
    this.bytes = await saveIndex(
      this.key,
      {
        format: 1,
        root: this.root,
        vcs: this.vcs,
        rules: this.rules,
        builtAt: this.builtAt ?? Date.now(),
        ...(this.buildMs !== undefined ? { buildMs: this.buildMs } : {}),
        ...(this.changedAt ? { changedAt: this.changedAt } : {}),
        ...(this.verifiedAt ? { verifiedAt: this.verifiedAt } : {}),
        files: size.files,
        dirs: size.dirs,
      },
      this.table,
    ).catch((e) => {
      log.warn('file-index', `文件索引写盘失败：${this.root}`, e)
      return this.bytes
    })
  }

  // ---------- 查询（相对根目录） ----------

  find(q: string, opts?: FindOpts): FindHit[] {
    return this.table.find(q, opts)
  }

  /** 按文件夹取：先现场核对这一层（递归时这棵子树，最多 2000 个目录），结果总是和磁盘一致（设计稿 5.6） */
  async list(rel: string, recursive: boolean, ext?: string[], dirsOnly?: boolean) {
    const r = rel.replace(/^\.?\/+|\/+$/g, '')
    // 只取一层时现场核对这一层（一次 stat，很便宜）；整棵子树不现场核对：插件（GameTest、跳转索引）一打开页面就并发要好几棵，
    // 每棵都 stat 上千个目录会把页面拖慢（用户 2026-11-23 反馈 GameTest 页一直转圈）；整棵靠系统通知和定时核对跟上
    if (!recursive && (this.state === 'ready' || this.state === 'verifying'))
      await this.verify({ under: r, by: 'verify', limit: 1 })
    return this.table.list(r, recursive, ext, dirsOnly)
  }

  glob(patterns: string[]) {
    return this.table.glob(patterns)
  }

  has(rel: string) {
    return this.table.has(rel)
  }

  /** 正在跑的全量或核对（Agent 的 rebuild / refresh 等它） */
  idle() {
    return this.running ?? Promise.resolve()
  }

  /** 这个路径（绝对）在不在这份索引的范围里 */
  covers(abs: string) {
    const rel = path.relative(this.root, path.resolve(abs))
    return !rel.startsWith('..') && !path.isAbsolute(rel) && !this.skipped(`${rel.split(path.sep).join('/')}/x`)
  }

  relOf(abs: string) {
    return path.relative(this.root, path.resolve(abs)).split(path.sep).join('/')
  }

  absOf(rel: string) {
    return path.join(this.root, rel)
  }
}

export { joinRel }
