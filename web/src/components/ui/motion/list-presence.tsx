import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motionMs, motionOn } from '@/lib/motion'

/**
 * 列表增删的进出场（ADR 0097）：删掉、归档的一项先留在原位放完退场（淡出左移，再收起高度），再真正拿掉；
 * enter 时新出现的项用已有的 row-enter（从上方浮入、底色亮一下）。第一次渲染的项不放进场。
 * 设置里关了「列表增删」时直接增删。
 *
 * 用法：<ListPresence items={rows} itemKey={(r) => r.id}>{(r) => <Row … />}</ListPresence>
 * 退场的那一项照旧用它最后一次的数据渲染，点不到（pointer-events: none）。
 */
export function ListPresence<T>({
  items,
  itemKey,
  children,
  enter = false,
}: {
  items: T[]
  itemKey: (item: T) => string
  children: (item: T) => ReactNode
  /** 新出现的项加进场动画（列表本身没有自己的 row-enter 时用） */
  enter?: boolean
}) {
  const [exiting, setExiting] = useState<Map<string, { item: T; index: number }>>(new Map())
  const prev = useRef<T[] | null>(null)
  // 第一次渲染时就在的项不放进场；之后出现的一直包在 row-enter 里（包法不变，组件不会被重挂）
  const [initial] = useState(() => new Set(items.map(itemKey)))
  const timers = useRef(new Map<string, number>())

  // 和上一次比：不见了的项放进退场表，放完再删；又出现了的项从退场表里拿掉
  useLayoutEffect(() => {
    const before = prev.current
    prev.current = items
    const now = new Set(items.map(itemKey))
    if (!before) return
    const gone = before.map((it, index) => ({ it, index, k: itemKey(it) })).filter((x) => !now.has(x.k))
    const back = [...exiting.keys()].filter((k) => now.has(k))
    if (!gone.length && !back.length) return
    if (!motionOn('list')) {
      if (back.length) setExiting(new Map([...exiting].filter(([k]) => !now.has(k))))
      return
    }
    const next = new Map([...exiting].filter(([k]) => !now.has(k)))
    for (const g of gone) {
      next.set(g.k, { item: g.it, index: g.index })
      window.clearTimeout(timers.current.get(g.k))
      timers.current.set(
        g.k,
        window.setTimeout(
          () => {
            timers.current.delete(g.k)
            setExiting((m) => {
              const n = new Map(m)
              n.delete(g.k)
              return n
            })
          },
          motionMs(120 + 200) + 20,
        ),
      )
    }
    setExiting(next)
    // 只在列表变了时比；exiting 是这里自己维护的
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [items])

  useLayoutEffect(() => {
    const t = timers.current
    return () => t.forEach((id) => window.clearTimeout(id))
  }, [])

  // 退场的项插回它原来的位置（按旧下标，超出就放最后）
  const rows: { k: string; item: T; out: boolean }[] = items.map((item) => ({ k: itemKey(item), item, out: false }))
  ;[...exiting]
    .sort((a, b) => a[1].index - b[1].index)
    .forEach(([k, v]) => rows.splice(Math.min(v.index, rows.length), 0, { k, item: v.item, out: true }))

  const fresh = (k: string) => enter && !initial.has(k)
  return (
    <>
      {rows.map((r) =>
        r.out ? (
          <div key={r.k} className="row-exit" aria-hidden>
            <div>{children(r.item)}</div>
          </div>
        ) : fresh(r.k) ? (
          <div key={r.k} className="row-enter">
            {children(r.item)}
          </div>
        ) : (
          <Fragment key={r.k}>{children(r.item)}</Fragment>
        ),
      )}
    </>
  )
}
