import { useCallback, useRef } from 'react'
import { mountsContract as K } from '@shared/api-contract/mounts'
import { t } from '@shared/i18n'
import type { MountBody, MountsState } from '@shared/mounts/schema'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'
import { pickDiff, pickLocally, recommendedFor } from './view'

/** 改勾选的接口一次能做三件事，不做的那几件要写明 */
const NO_PICKS = { set: {}, reset: false, seen: false }

/**
 * 「挂载到 Agent」的整份状态和改它的操作：挂载页、MCP 页的「外面也用」共用。
 * 勾选先按同一份联动规则算一遍马上显示，再以服务端返回的为准；失败就退回服务端现在的样子并提示。
 * 别处改了（插件开关、MCP 库、技能）跟着页面事件流上的通知重取，不轮询
 */
export function useMounts() {
  const latest = useRef<MountsState>(undefined)
  const inflight = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const res = useResource<MountsState>(
    // 有改动还在路上时不取：取回来的可能还没算上那次改动，勾选会跳回去再跳过来。改动回来时带着整份新状态
    () => (inflight.current && latest.current ? Promise.resolve(latest.current) : call(K.state)),
    { changed: 'mounts' },
  )
  latest.current = res.data
  const { set, reload } = res

  /** 排队发：连着点几下时服务端按点的顺序收到；最后一个回来才换上它的整份状态，中间的不换 */
  const send = useCallback(
    (fn: () => Promise<MountsState>): Promise<boolean> => {
      inflight.current++
      const run = queue.current.then(fn)
      queue.current = run.catch(() => undefined)
      return run.then(
        (s) => {
          if (!--inflight.current) set(s)
          return true
        },
        (e: Error) => {
          toast.error(e.message)
          if (!--inflight.current) void reload()
          return false
        },
      )
    },
    [set, reload],
  )

  /** 先显示算好的样子（渲染前连点两下也接着上一次的结果算） */
  const show = (next: MountsState) => {
    latest.current = next
    set(next)
  }

  const pick = (cli: string, changes: Record<string, boolean>) => {
    const cur = latest.current
    const name = cur?.agents.find((a) => a.cli === cli)?.name
    if (!cur || !name || !Object.keys(changes).length) return
    const r = pickLocally(cur, cli, changes)
    show(r.state)
    if (r.alsoOn.length) toast.message(t('{name}：跟着勾上了 {items}', { name, items: r.alsoOn.join(t('、')) }))
    if (r.alsoOff.length)
      toast.message(t('{name}：离不开它的也取消了：{items}', { name, items: r.alsoOff.join(t('、')) }))
    void send(() => call(K.picks, { body: { ...NO_PICKS, cli, set: changes } }))
  }

  /** 所有能分开勾的 Agent 都回到推荐的那一套；提示里能撤销 */
  const reset = () => {
    const cur = latest.current
    if (!cur) return
    const undo: [string, Record<string, boolean>][] = []
    let next = cur
    for (const row of cur.agents.filter((a) => a.native)) {
      const want = recommendedFor(cur.items, row)
      undo.push([row.cli, pickDiff(want, row.checked)])
      next = { ...next, agents: next.agents.map((a) => (a.cli === row.cli ? { ...a, checked: [...want] } : a)) }
      void send(() => call(K.picks, { body: { ...NO_PICKS, cli: row.cli, reset: true } }))
    }
    show(next)
    toast.success(t('已恢复推荐'), {
      action: { label: t('撤销'), onClick: () => undo.forEach(([cli, changes]) => pick(cli, changes)) },
    })
  }

  return {
    state: res.data,
    error: res.error,
    pick,
    reset,
    /** 新出来的都看过了。不用等、失败了也不打扰：下次打开再标一次「新」而已 */
    markSeen: (cli: string) => void call(K.picks, { body: { ...NO_PICKS, cli, seen: true } }).catch(() => undefined),
    /** 挪到别的分类；null 放回原来的 */
    move: (id: string, category: string | null) => send(() => call(K.category, { body: { id, category } })),
    /** 下面三个成功返回 true，失败已经提示过 */
    mount: (body: MountBody) => send(() => call(K.mount, { body: { force: false, ...body } })),
    unmount: (cli: string, force: boolean) => send(() => call(K.unmount, { body: { cli, force } })),
    unmountAll: () => send(() => call(K.unmountAll)),
  }
}
export type Mounts = ReturnType<typeof useMounts>
