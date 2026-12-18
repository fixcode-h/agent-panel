/**
 * 面板要用的本机程序没装时的提醒（server/local-programs/offers.ts）：先取一次，之后跟着推送的 local-programs 事件走，不轮询。
 */
import { localProgramsContract as C } from '@shared/api-contract/local-programs'
import type { ProgramOffer } from '@shared/local-programs/defs'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'

const NONE: ProgramOffer[] = []

export function useProgramOffers() {
  const r = useResource(() => call(C.offers).then((x) => x.offers), {
    push: { event: 'local-programs', take: (p: { offers: ProgramOffer[] }) => p.offers },
  })
  return [r.data ?? NONE, r.set] as const
}
