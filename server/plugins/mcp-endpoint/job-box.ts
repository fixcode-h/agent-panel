import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PARK_MS } from '../../../shared/external/limits.ts'
import type { ElicitResult } from './elicit.ts'
import type { EndpointCallCtx } from './http.ts'

/**
 * 面板外的调用用的任务箱（ADR 0114）：客户端等一次调用的时间有限（Codex 120 秒），做得久的先回编号，之后凭编号接着等。
 * 作业归 owner（会话 id），不归哪条连接：断了线、换了转接程序，同一个会话回来还取得到。
 * 对外入口直接用；GPT 生图在它上面加自己的字段
 */
export interface Job<T> {
  id: string
  owner: string
  title: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  startedAt: number
  endedAt?: number
  /** 最近一次进度；failed 时是原因 */
  note?: string
  result?: T
  /** 取消过、还没真的停下 */
  stopping?: boolean
  /** 正挂着等用户确认时，要问的那句话 */
  asking?: string
  /** 结果已经交出去过。交的时候连接断了会改回来：对面没收到 */
  taken?: boolean
}

export type Elicit = NonNullable<EndpointCallCtx['elicit']>

/** 交给作业自己用的 */
export interface JobRun {
  signal: AbortSignal
  note: (t: string) => void
  /**
   * 执行到一半要问用户。有人在 wait 着：用它的弹窗，问的这段时间 wait 的计时停住。没人等着（已经回过编号）：
   * 挂起 PARK_MS，等下一次 wait 带着弹窗来；没人来回 { how: 'gone' }，按没同意处理。
   * 等着的那次调用弹不了窗（没有 elicit）时马上回 0 毫秒的 cancel，和「弹不出来」同一种写法
   */
  ask: (message: string, timeoutMs: number) => Promise<ElicitResult>
}

export interface JobMeta {
  owner: string
  title: string
  /** 同一个 owner 里写了同一个 same 的算同一件事：没做完时再来一次直接接上，不做第二遍 */
  same?: string
  /** 写了同一个 lane 的一次只跑一个，后来的排队 */
  lane?: string
}

export interface JobBoxOptions {
  /** 编号的开头，例如 x → x_3f9a21 */
  prefix: string
  /** 做完的留多久，默认 24 小时 */
  keepMs?: number
  /** 一个 owner 名下，已经取走的最多留几个（默认 30）：结果里常有截图，全留一天会占很多内存。没取走的不受它管 */
  keepTaken?: number
  /** 写了才落盘、重启后能续接 */
  file?: string
  onChange?: () => void
  /** 挂着等人来问的上限，默认 PARK_MS；单测用短的 */
  parkMs?: number
}

/** 正在等结果的一次调用 */
interface Waiter {
  elicit?: Elicit
  /** 弹窗开着时停住它的计时 */
  pause: () => void
  resume: () => void
}

/** 作业要问用户的一次：等到有能弹窗的调用来了才弹 */
interface Asking {
  message: string
  timeoutMs: number
  end: (r: ElicitResult) => void
  parked?: ReturnType<typeof setTimeout>
  shown?: boolean
}

interface Entry<J> {
  job: J
  same?: string
  lane?: string
  ctl: AbortController
  run: (c: JobRun) => Promise<unknown>
  begun: boolean
  /** 有了结论（做完、失败、取消）以后完成 */
  over: Promise<void>
  finish: () => void
  waiters: Set<Waiter>
  asks: Asking[]
}

const NO_WINDOW: ElicitResult = { how: 'cancel', ms: 0 }

export class JobBox<T, X extends object = {}> {
  private all = new Map<string, Entry<Job<T> & X>>()
  /** 读文件时还在跑的：交给 restore() 续接 */
  private interrupted: Entry<Job<T> & X>[] = []
  private saveTimer?: ReturnType<typeof setTimeout>
  private o: JobBoxOptions

  constructor(o: JobBoxOptions) {
    this.o = o
  }

  /**
   * 自己也按 owner + same 去重：两条一样的同时到、都过了前面的检查时，后一条拿到前一条的作业。
   * run 要到下一个微任务才开始，里面可以直接改 start 返回的那个作业上自己的字段（改完调 save）
   */
  start(meta: JobMeta & X, run: (c: JobRun) => Promise<T>): Job<T> & X {
    const { same, lane, ...rest } = meta
    const old = same === undefined ? undefined : this.running(meta.owner, same)
    if (old) return old
    this.prune()
    let id: string
    do id = `${this.o.prefix}_${randomBytes(3).toString('hex')}`
    while (this.all.has(id))
    const job = { ...rest, id, state: 'running', startedAt: Date.now() } as unknown as Job<T> & X
    return this.begin(this.entry(job, run, same, lane))
  }

  private entry(job: Job<T> & X, run: Entry<Job<T> & X>['run'], same?: string, lane?: string): Entry<Job<T> & X> {
    let finish = () => {}
    const over = new Promise<void>((r) => (finish = r))
    const ctl = new AbortController()
    return { job, same, lane, ctl, run, begun: false, over, finish, waiters: new Set(), asks: [] }
  }

  private begin(e: Entry<Job<T> & X>): Job<T> & X {
    this.all.set(e.job.id, e)
    if (e.lane === undefined || !this.laneBusy(e.lane)) void this.go(e)
    else e.job.note = '排队中：前面还有一个在跑'
    this.changed()
    return e.job
  }

  private laneBusy = (lane: string) =>
    [...this.all.values()].some((e) => e.lane === lane && e.begun && e.job.state === 'running')

  private async go(e: Entry<Job<T> & X>) {
    const { job, ctl } = e
    e.begun = true
    job.note = undefined
    try {
      await Promise.resolve()
      job.result = (await e.run({
        signal: ctl.signal,
        note: (t) => void (job.note = t),
        ask: (message, timeoutMs) => this.ask(e, message, timeoutMs),
      })) as T
      this.settle(e, 'done')
    } catch (err) {
      job.note = (err as Error).message
      this.settle(e, ctl.signal.aborted ? 'cancelled' : 'failed')
    }
  }

  private settle(e: Entry<Job<T> & X>, state: Job<T>['state']) {
    // 作业已经收尾，它没等回答就不管了的窗口也收掉
    for (const a of [...e.asks]) a.end({ how: 'gone' })
    e.job.state = state
    e.job.endedAt = Date.now()
    e.job.stopping = undefined
    e.finish()
    // 同一条道上排着的下一个，按登记的先后（Map 保留插入顺序）。要赶在 onChange 之前：那边可能又登记一个，抢到前面去
    if (e.lane !== undefined && !this.laneBusy(e.lane)) {
      const next = [...this.all.values()].find((x) => x.lane === e.lane && !x.begun && x.job.state === 'running')
      if (next) void this.go(next)
    }
    this.changed()
  }

  // ---------- 执行中问用户 ----------

  private ask(e: Entry<Job<T> & X>, message: string, timeoutMs: number): Promise<ElicitResult> {
    if (e.ctl.signal.aborted) return Promise.resolve({ how: 'gone' })
    return new Promise((resolve) => {
      const a: Asking = {
        message,
        timeoutMs,
        end: (r) => {
          clearTimeout(a.parked)
          e.asks = e.asks.filter((x) => x !== a)
          e.job.asking = e.asks[0]?.message
          resolve(r)
          this.showNext(e)
        },
      }
      e.asks.push(a)
      e.job.asking = e.asks[0]!.message
      this.showNext(e)
      this.changed()
    })
  }

  /** 一个作业一次只弹一个；有调用在等就用它的窗口弹，没有就挂着，下一次 wait 会再走到这里 */
  private showNext(e: Entry<Job<T> & X>) {
    const a = e.asks[0]
    if (!a || a.shown) return
    const by = [...e.waiters].find((w) => w.elicit)
    if (!by) {
      if (e.waiters.size) return a.end(NO_WINDOW)
      a.parked ??= setTimeout(() => a.end({ how: 'gone' }), this.o.parkMs ?? PARK_MS)
      return
    }
    clearTimeout(a.parked)
    a.shown = true
    by.pause()
    // 作业被取消（在别的调用里取消的）时窗口要跟着收掉
    by.elicit!(a.message, { timeoutMs: a.timeoutMs, signal: e.ctl.signal })
      .catch((): ElicitResult => ({ how: 'gone' }))
      .then((r) => {
        by.resume()
        a.end(r)
      })
  }

  // ---------- 等结果 ----------

  private find(owner: string, id: string) {
    const e = this.all.get(id)
    return e?.job.owner === owner ? e : undefined
  }

  /** 同一个 owner、同一个 same 还没结束的那一个 */
  running(owner: string, same: string): (Job<T> & X) | undefined {
    for (const e of this.all.values())
      if (e.job.owner === owner && e.same === same && e.job.state === 'running') return e.job
    return undefined
  }

  /** 等到做完、到点，或 signal 中止（只是不等了，作业不停）。o.elicit 是这次调用的弹窗，作业执行中要问用户就用它 */
  async wait(
    owner: string,
    id: string,
    ms: number,
    o: { signal?: AbortSignal; elicit?: Elicit } = {},
  ): Promise<(Job<T> & X) | undefined> {
    const e = this.find(owner, id)
    if (!e) return undefined
    if (e.job.state === 'running' && !o.signal?.aborted) await this.waitFor(e, ms, o)
    if (e.job.state !== 'running' && !o.signal?.aborted) {
      e.job.taken = true
      // 结果交出去的路上连接断了（调用方随后中止 signal）：对面没收到，算还没取
      o.signal?.addEventListener('abort', () => (e.job.taken = undefined), { once: true })
    }
    return e.job
  }

  private waitFor(e: Entry<Job<T> & X>, ms: number, o: { signal?: AbortSignal; elicit?: Elicit }): Promise<void> {
    return new Promise((resolve) => {
      let left = ms
      let from = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      let stopped = false
      const stop = () => {
        stopped = true
        clearTimeout(timer)
        e.waiters.delete(w)
        o.signal?.removeEventListener('abort', stop)
        resolve()
      }
      const w: Waiter = {
        elicit: o.elicit,
        pause: () => {
          clearTimeout(timer)
          left -= performance.now() - from
        },
        resume: () => {
          // 弹着窗口的时候这次调用已经断了
          if (stopped) return
          from = performance.now()
          timer = setTimeout(stop, Math.max(0, left))
        },
      }
      w.resume()
      e.waiters.add(w)
      o.signal?.addEventListener('abort', stop, { once: true })
      void e.over.then(stop)
      this.showNext(e)
    })
  }

  /** 这个 owner 的作业：没取过的（在跑的、做完的）排前面，各自新的在前。回包断了以后 Agent 靠它找回结果 */
  mine(owner: string): (Job<T> & X)[] {
    this.prune()
    return [...this.all.values()]
      .map((e) => e.job)
      .filter((j) => j.owner === owner)
      .sort((a, b) => Number(!!a.taken) - Number(!!b.taken) || b.startedAt - a.startedAt)
  }

  /** 中止 signal。工具不理会、还在跑的，state 留在 running 并标 stopping，直到真的停下 */
  cancel(owner: string, id: string): boolean {
    const e = this.find(owner, id)
    if (!e || e.job.state !== 'running') return false
    e.ctl.abort(new Error('已取消'))
    if (!e.begun) {
      // 还在排队：根本不用跑
      e.begun = true
      e.job.note = '还没开始就取消了'
      this.settle(e, 'cancelled')
      return true
    }
    e.job.stopping = true
    for (const a of [...e.asks]) if (!a.shown) a.end({ how: 'gone' })
    this.changed()
    return true
  }

  /** 正在跑的总数（更新面板前要等它们）；maxAgeMs：只算开始不到这么久的 */
  busy(maxAgeMs = Infinity): number {
    const now = Date.now()
    return [...this.all.values()].filter((e) => e.job.state === 'running' && now - e.job.startedAt < maxAgeMs).length
  }

  /** 过期的、取走太多的清掉 */
  private prune() {
    const old = Date.now() - (this.o.keepMs ?? 24 * 3600_000)
    const taken = new Map<string, number>()
    // 从新到旧数：每个 owner 只留最近取走的那几个
    for (const [id, e] of [...this.all].reverse()) {
      const j = e.job
      if (j.state === 'running') continue
      const n = j.taken ? (taken.get(j.owner) ?? 0) + 1 : 0
      if (n) taken.set(j.owner, n)
      if ((j.endedAt ?? j.startedAt) < old || n > (this.o.keepTaken ?? 30)) this.all.delete(id)
    }
  }

  // ---------- 落盘续接（写了 file 才有） ----------

  private changed() {
    this.save()
    this.o.onChange?.()
  }

  /** 改了自己加的字段以后调；now 表示马上写（交接、退出前） */
  save(now = false) {
    const file = this.o.file
    if (!file) return
    clearTimeout(this.saveTimer)
    if (!now) {
      this.saveTimer = setTimeout(() => this.save(true), 300)
      return
    }
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify([...this.all.values()].map((e) => ({ ...e.job, same: e.same, lane: e.lane }))))
      renameSync(tmp, file)
    } catch {
      // 磁盘满、文件正被占用：写不下只影响重启后续接，手上的作业照跑
    }
  }

  /** 读回落盘的作业。还在跑的要再调 restore 才会真的接着跑 */
  load(): void {
    this.all.clear()
    this.interrupted = []
    let list: unknown
    try {
      list = JSON.parse(readFileSync(this.o.file ?? '', 'utf8'))
    } catch {
      return // 还没有记录，或者写坏了：当没有
    }
    for (const x of Array.isArray(list) ? (list as (Job<T> & X & JobMeta)[]) : []) {
      if (!x?.id || !x.owner) continue
      const { same, lane, ...job } = x
      const e = this.entry(job as unknown as Job<T> & X, async () => {}, same, lane)
      this.all.set(e.job.id, e)
      if (e.job.state === 'running') this.interrupted.push(e)
      else e.finish()
    }
    this.prune()
  }

  /** 重启后把没做完的接着跑：again 返回怎么跑，返回文字就按这个原因记成失败。返回接上了几个 */
  restore(again: (j: Job<T> & X) => ((c: JobRun) => Promise<T>) | string): number {
    const list = this.interrupted
    this.interrupted = []
    let n = 0
    for (const e of list) {
      const run = again(e.job)
      // 上一个进程里的状态，这里从头来
      e.job.stopping = e.job.asking = undefined
      if (typeof run === 'string') {
        e.job.note = run
        this.settle(e, 'failed')
        continue
      }
      e.run = run
      this.begin(e)
      n++
    }
    return n
  }
}
