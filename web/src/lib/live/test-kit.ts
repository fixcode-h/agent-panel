/** 单测用的假浏览器：EventSource、document 的前后台、登记接口。先装上再引被测的模块 */
export class FakeSource {
  static readonly CLOSED = 2
  static all: FakeSource[] = []
  static get last() {
    return FakeSource.all.at(-1)!
  }
  readyState = 0
  private readonly fns = new Map<string, Set<(e: { type: string; data?: string }) => void>>()
  constructor(readonly url: string) {
    FakeSource.all.push(this)
  }
  addEventListener(type: string, fn: (e: { type: string; data?: string }) => void) {
    this.fns.set(type, (this.fns.get(type) ?? new Set()).add(fn))
  }
  removeEventListener(type: string, fn: (e: { type: string; data?: string }) => void) {
    this.fns.get(type)?.delete(fn)
  }
  close() {
    this.readyState = FakeSource.CLOSED
  }
  emit(type: string, data?: unknown) {
    for (const fn of [...(this.fns.get(type) ?? [])]) fn({ type, data: JSON.stringify(data) })
  }
  /** 连上：和真的一样先 open 再 hello */
  hello(conn: string) {
    this.readyState = 1
    this.emit('open')
    this.emit('hello', { conn })
  }
  /** 断线，浏览器自己会重连；closed 为 true 是服务端回了错误状态，浏览器不再重连 */
  drop(closed = false) {
    this.readyState = closed ? FakeSource.CLOSED : 0
    this.emit('error')
  }
}

const doc = Object.assign(new EventTarget(), { hidden: false })
export function setHidden(hidden: boolean) {
  doc.hidden = hidden
  doc.dispatchEvent(new Event('visibilitychange'))
}
/** 浏览器让标签页休眠 / 醒来 */
export const lifecycle = (type: 'freeze' | 'resume') => doc.dispatchEvent(new Event(type))

export interface FakeCall {
  path: string
  body: Record<string, string>
  /** 让这个请求返回；给字符串就是失败 */
  done: (r: { ok: boolean } | string) => void
}
export const calls: FakeCall[] = []

export function installFakes() {
  Object.assign(globalThis, {
    EventSource: FakeSource,
    document: doc,
    fetch: (url: string, init: { body: string }) =>
      new Promise((res, rej) =>
        calls.push({
          path: url.replace('/api', ''),
          body: JSON.parse(init.body),
          done: (r) => (typeof r === 'string' ? rej(new TypeError(r)) : res(Response.json(r))),
        }),
      ),
  })
}
/** 等已经排上的微任务都跑完（fetch 返回后的几层 then）。单测跑在 Node 里，网页代码的类型里没有 setImmediate */
export const flush = () =>
  new Promise<void>((r) => (globalThis as unknown as { setImmediate: (f: () => void) => void }).setImmediate(r))
