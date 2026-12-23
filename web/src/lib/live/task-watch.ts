/**
 * 盯一个对话的实时推送：在页面事件流那一条连接上登记「我在看这个对话、手上是哪个版本」
 * （接口 shared/api-contract/task-push.ts，服务端 server/tasks/push/），推送按登记编号分到这里。
 *
 * 连接每次换新（断线重连、在后台让出后切回来）都带着手上的版本重新登记，服务端只补断开期间的变化。
 * 登记失败隔一会儿再试；同一个页面可以同时盯好几个对话，同一个对话也可以盯两处，各算各的。
 */
import { taskPushContract as C } from '@shared/api-contract/task-push'
import { taskPushEvent, type TaskPush } from '@shared/live/task-push'
import { call } from '../api/call'
import { onPageConn, openPageStream, pageConn, pageConnGone } from './page-stream'

/** 登记失败、服务端读对话出错后隔多久再登记；和事件流自己的重连间隔差不多 */
const RETRY_MS = 3000

let last = 0 // 模块状态：运行时，登记编号的计数，只要在这个页面里不重复

export interface TaskWatchOpts {
  /** 手上那份对话的版本，没有就给空串（服务端发整份） */
  rev: string
  /** 收到整份或增量；返回 false 表示增量合不上（漏了一段），这里会重新要一份整的 */
  onPush: (p: Extract<TaskPush, { kind: 'full' | 'patch' }>) => boolean
  /** 连不上、登记不上：会自己接着重试，每次失败都调 */
  onFail: () => void
}

/** 开始盯；返回停止的函数 */
export function watchTask(taskId: string, o: TaskWatchOpts) {
  const sub = `w${++last}`
  let rev = o.rev
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 在哪条连接上登记过：撤销只对它有意义，连接换了服务端已经随旧连接清掉 */
  let on = ''
  /** 还没返回的登记请求：撤销排在它们后面发，不然撤销先到、登记后到，服务端就一直推给没人听的编号 */
  const flying = new Set<Promise<void>>()
  /** 在等整份：之前那次登记的增量可能还在路上，合到旧的上面没有意义 */
  let resync = false

  const again = () => {
    clearTimeout(timer)
    // 这时没连着就不用登记，连上时 onPageConn 会来
    timer = setTimeout(() => pageConn() && register(pageConn()), RETRY_MS)
  }

  function register(conn: string) {
    clearTimeout(timer)
    on = conn
    const req = call(C.open, { body: { conn, sub, task: taskId, rev } })
      .then(
        (r) => {
          if (stopped || on !== conn || r.ok) return
          pageConnGone(conn)
        },
        () => {
          if (stopped || on !== conn) return
          o.onFail()
          again()
        },
      )
      .finally(() => flying.delete(req))
    flying.add(req)
  }

  function take(p: TaskPush) {
    if (stopped) return
    if (p.kind === 'gone') return stop()
    if (p.kind === 'error') {
      o.onFail()
      return again()
    }
    if (resync && p.kind !== 'full') return
    resync = false
    if (o.onPush(p)) {
      rev = p.rev
      return
    }
    rev = ''
    resync = true
    register(on)
  }

  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    offConn()
    const conn = on
    stream.close()
    if (!conn || pageConn() !== conn) return
    void Promise.allSettled([...flying]).then(() => {
      if (pageConn() === conn) call(C.close, { body: { conn, sub } }).catch(() => {})
    })
  }

  const stream = openPageStream()
  stream.on(taskPushEvent(sub), (e) => take(JSON.parse(e.data) as TaskPush))
  stream.on('error', () => o.onFail())
  const offConn = onPageConn(register)
  return stop
}
