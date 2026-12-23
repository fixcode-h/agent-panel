/**
 * 测试用的「一个页面」：接上页面事件流、登记要看的对话、按编号取推送。
 * 单测（直接调路由）和端到端（连真服务）共用，request 收相对 /api 的路径
 */
import { taskPushEvent, type TaskPush } from '../../../shared/live/task-push.ts'

type Req = (path: string, init?: RequestInit) => Response | Promise<Response>

export async function openPage(request: Req) {
  const res = await request('/app/events')
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  /** 读到了、还没人要的事件 */
  const later: { event: string; data: unknown }[] = []

  /** 取下一条名字对得上的事件；ms 到了还没有就返回 null。没人取的时候不读，正好当「收得慢的页面」 */
  async function next(event: string, ms = 10_000): Promise<{ event: string; data: unknown } | null> {
    const until = Date.now() + ms
    for (;;) {
      const i = later.findIndex((x) => x.event === event)
      if (i >= 0) return later.splice(i, 1)[0]
      const got = await read(until - Date.now())
      if (!got) return null
    }
  }
  let reading: ReturnType<typeof reader.read> | null = null
  async function read(ms: number) {
    reading ??= reader.read()
    let timer: ReturnType<typeof setTimeout> | undefined
    const r = await Promise.race([
      reading,
      new Promise<null>((done) => (timer = setTimeout(() => done(null), Math.max(0, ms)))),
    ])
    clearTimeout(timer)
    if (!r) return false
    reading = null
    if (r.done) return false
    buf += dec.decode(r.value, { stream: true })
    const blocks = buf.split('\n\n')
    buf = blocks.pop()!
    for (const b of blocks) {
      const field = (name: string) =>
        b
          .split('\n')
          .find((l) => l.startsWith(`${name}: `))
          ?.slice(name.length + 2) ?? ''
      later.push({ event: field('event'), data: JSON.parse(field('data') || 'null') })
    }
    return true
  }

  const { conn } = (await next('hello'))!.data as { conn: string }
  const post = async (path: string, body: unknown) => {
    const r = await request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await r.json()) as { ok: boolean }
  }
  return {
    conn,
    next,
    /** 登记看一个对话；sub 是登记编号 */
    watch: (task: string, sub = 'a', rev = '') => post('/tasks/push/open', { conn, sub, task, rev }),
    unwatch: (sub = 'a') => post('/tasks/push/close', { conn, sub }),
    /** 这个登记的下一包 */
    push: async (sub = 'a', ms?: number) => ((await next(taskPushEvent(sub), ms))?.data ?? null) as TaskPush | null,
    close: () => reader.cancel().catch(() => {}),
  }
}
