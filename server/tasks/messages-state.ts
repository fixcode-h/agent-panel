import type { MessagesFileState } from './messages-write.ts'

/**
 * 每个对话「盘上写到哪了」：对话文件上次写完的样子、上次写盘的时间和花了多久，连同算指纹的缓存一起留、一起丢。
 *
 * 和内存里留几份完整对话（store.ts 的 full，十几份）分开算。以前完整对话一被挤出内存，这几样也跟着丢：
 * 同时在跑的对话多于 12 个、或几个长对话互相挤时，每次存盘都不知道盘上写到哪，只好整份重写
 * （14 条 400 万字符的对话各存 4 次写了 324 MB，追加只要 0.6 MB）。
 * 这几样只有逐条的 id 和短指纹，600 条消息的对话约 0.2 MB，对话本身是它的几十倍
 */

/** 被挤出内存以后，多久没写过就不留了：在跑的对话几秒存一次，隔了这么久多半已经停下；丢了只是下次多整份写一遍 */
const KEEP_MS = 10 * 60_000
/** 最多留这么多个对话的，写得最早的先丢 */
const KEEP_MAX = 300

export function createMessagesStates(o: {
  /** 逐条指纹的缓存（createStampTracker）：没有它就要把整个对话的工具输出重扫一遍，所以跟着一起留 */
  stamps: { forget(id: string): void; clear(): void }
  /** 现在不能丢的：完整对话还在内存里、合并窗口里还排着要写 */
  busy: (id: string) => boolean
  keepMs?: number
  keepMax?: number
}) {
  const states = new Map<string, MessagesFileState>()
  /** 上次真的写了盘的时间和花的毫秒；写一次挪到最后，所以从头数就是写得最早的 */
  const writes = new Map<string, { at: number; ms: number }>()

  const forget = (id: string) => {
    states.delete(id)
    writes.delete(id)
    o.stamps.forget(id)
  }

  return {
    get: (id: string) => states.get(id),
    /** 上次写盘：合并窗口按它算 */
    lastWrite: (id: string) => writes.get(id),
    /** 从盘上读到的样子；undefined 是「不知道」（文件没了、旧格式、有坏行、追加失败），下一次整份重写 */
    know(id: string, st: MessagesFileState | undefined) {
      if (st) states.set(id, st)
      else states.delete(id)
    },
    wrote(id: string, st: MessagesFileState, ms: number) {
      states.set(id, st)
      writes.delete(id)
      writes.set(id, { at: Date.now(), ms })
    },
    /** 完整对话被挤出内存了：只读过没写过的一起丢（下次读回来按内容重新记上），写过的留一阵 */
    evicted(id: string) {
      if (!writes.has(id) && !o.busy(id)) forget(id)
      const before = Date.now() - (o.keepMs ?? KEEP_MS)
      let over = writes.size - (o.keepMax ?? KEEP_MAX)
      for (const [old, w] of writes) {
        if (w.at > before && over <= 0) break
        if (o.busy(old)) continue
        forget(old)
        over--
      }
    },
    forget,
    clear() {
      states.clear()
      writes.clear()
      o.stamps.clear()
    },
  }
}
