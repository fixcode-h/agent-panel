import { mountsContract as K } from '@shared/api-contract/mounts'
import { t } from '@shared/i18n'
import type { MountBody, MountsState } from '@shared/mounts/schema'
import { call } from '@/lib/api/call'
import { useQueuedResource } from '@/lib/api/use-queued-resource'
import { toast } from '@/lib/toast'
import { movedCopies, pickDiff, pickLocally, recommendedFor } from './view'

/** 改勾选的接口一次能做三件事，不做的那几件要写明 */
const NO_PICKS = { set: {}, reset: false, seen: false }

/**
 * 「挂载到 Agent」的整份状态和改它的操作：挂载页、MCP 页的「外面也用」共用。
 * 勾选先按同一份联动规则算一遍马上显示，再以服务端返回的为准；失败就退回服务端现在的样子并提示。
 * 别处改了（插件开关、MCP 库、技能）跟着页面事件流上的通知重取，不轮询
 */
export function useMounts() {
  const res = useQueuedResource<MountsState>(() => call(K.state), { changed: 'mounts' })
  const { latest, send, show } = res

  const pick = (cli: string, changes: Record<string, boolean>) => {
    const cur = latest.current
    const name = cur?.agents.find((a) => a.cli === cli)?.name
    if (!cur || !name || !Object.keys(changes).length) return
    const r = pickLocally(cur, cli, changes)
    show(r.state)
    // 同一个 Agent 只留最后一条：来回点时「跟着勾上了」和「也取消了」摞在一起，说的是相反的事
    const id = `mount-pick-${cli}`
    if (r.alsoOn.length) toast.message(t('{name}：跟着勾上了 {items}', { name, items: r.alsoOn.join(t('、')) }), { id })
    if (r.alsoOff.length)
      toast.message(t('{name}：离不开它的也取消了：{items}', { name, items: r.alsoOff.join(t('、')) }), { id })
    void send(() => call(K.picks, { body: { ...NO_PICKS, cli, set: changes } })).then((s) => sayMoved(cur, s, cli))
  }

  /** 挂着的时候勾上一个以前单独装过的技能：那一份已经移进回收站（两份会重复），不说的话用户会以为丢了 */
  const sayMoved = (before: MountsState, after: MountsState | undefined, cli: string) => {
    const a = before.agents.find((x) => x.cli === cli)
    const b = after?.agents.find((x) => x.cli === cli)
    const items = a && b ? movedCopies(a, b) : []
    if (a && items.length)
      toast.message(
        t('{name}：以前单独装的 {items} 移进了回收站，免得同一个技能出现两次。30 天内可以恢复。', {
          name: a.name,
          items: items.join(t('、')),
        }),
      )
  }

  /** 所有能分开勾的 Agent 都回到推荐的那一套；提示里能撤销 */
  const reset = () => {
    const cur = latest.current
    if (!cur) return
    const undo: [string, Record<string, boolean>][] = []
    const sent: Promise<MountsState | undefined>[] = []
    let next = cur
    for (const row of cur.agents.filter((a) => a.native)) {
      const want = recommendedFor(cur.items, row)
      undo.push([row.cli, pickDiff(want, row.checked)])
      next = { ...next, agents: next.agents.map((a) => (a.cli === row.cli ? { ...a, checked: [...want] } : a)) }
      sent.push(send(() => call(K.picks, { body: { ...NO_PICKS, cli: row.cli, reset: true } })))
    }
    show(next)
    // 都做成了才说：先弹的话，接口失败时「已恢复」和报错会同时出现
    void Promise.all(sent).then((done) => {
      if (!done.every(Boolean)) return
      undo.forEach(([cli], i) => sayMoved(cur, done[i], cli))
      toast.success(t('已恢复推荐'), {
        action: { label: t('撤销'), onClick: () => undo.forEach(([cli, changes]) => pick(cli, changes)) },
      })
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
    /** 下面三个成了返回服务端的整份新状态；失败已经提示过，返回空 */
    mount: (body: MountBody) => send(() => call(K.mount, { body: { force: false, ...body } })),
    unmount: (cli: string, force: boolean) => send(() => call(K.unmount, { body: { cli, force } })),
    unmountAll: () => send(() => call(K.unmountAll)),
  }
}
export type Mounts = ReturnType<typeof useMounts>
