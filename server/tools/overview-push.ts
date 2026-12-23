/**
 * 小工具推整份状态给页面的共用做法：一变就整份推，页面收到就换掉、不拼不轮询。
 *
 * 算一份状态要等（查账号要起命令行，第一次好几秒），不能每次变化各算各的、算完就发：
 * 先开始的可能后算完，页面最后停在旧的那份上（frpc 早连上了还显示「连接中」），还白起一堆进程。
 * 所以同一时间只算一份；算的时候又变了，手上这份不发，接着算新的。
 */
import { log } from '../log.ts'
import { signalPages, type PageSignal } from '../page-events.ts'

/** 一直在变时连着几份都没发出去就先发一份，不让页面干等 */
const MAX_SKIP = 3

export function overviewPusher(o: {
  /** 日志里写哪个工具 */
  scope: string
  /** 现算一份。要等的先等完，最后再一口气取内存里的状态，这样同一份里的各项是同一刻的 */
  make: () => Promise<PageSignal>
  /** 状态变了：多久内的合成一次，0 是马上推 */
  soonMs: number
  /** 下载进度这类高频的：多久推一次 */
  slowMs: number
  send?: (s: PageSignal) => unknown
}) {
  const send = o.send ?? signalPages
  let timer: NodeJS.Timeout | undefined
  let due = 0
  let making = false
  let dirty = false

  const run = async () => {
    dirty = true
    if (making) return
    making = true
    let skipped = 0
    while (dirty) {
      dirty = false
      // 约好的下一次也不用了：这一份会带上到现在为止的变化
      clearTimeout(timer)
      timer = undefined
      try {
        const s = await o.make()
        if (dirty && ++skipped < MAX_SKIP) continue
        skipped = 0
        send(s)
      } catch (e) {
        log.warn(o.scope, '推送状态给页面失败', { error: (e as Error).message })
      }
    }
    making = false
  }

  /** now：状态变化马上推；false：进度这类，攒一会儿 */
  return (now = true) => {
    const ms = now ? o.soonMs : o.slowMs
    if (!ms) return void run()
    const at = Date.now() + ms
    // 已经约了更早的一次，那次会带上这次的变化
    if (timer && due <= at) return
    clearTimeout(timer)
    due = at
    timer = setTimeout(() => {
      timer = undefined
      void run()
    }, ms)
    timer.unref?.()
  }
}
