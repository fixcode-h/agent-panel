/**
 * 「这份数据变了」的通知（shared/live/changed.ts）：服务端只说哪一类变了，这里按类别（和 key）分给订阅的地方，
 * 订阅方重新取一次。断线重连上之后也调一次：断开期间的通知丢了。
 * 组件里一般不直接用它，用 web/src/lib/api/use-resource.ts 的 `changed` 选项
 */
import { changedHits, type ChangedResource, type ChangedSignal } from '@shared/live/changed'
import { subscribePage } from './page-stream'

export function onResourceChanged(what: ChangedResource, key: string | undefined, fn: () => void) {
  return subscribePage<ChangedSignal>('changed', (s) => changedHits(s, what, key) && fn(), fn)
}
