import { useState } from 'react'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { RdpReport } from '@shared/tools/frp/schema'
import type { ToolStep } from '@shared/tools/step-job'
import { call } from '@/lib/api/call'
import type { FrpPage } from './use-frp'

/** 两种检查的结果：连通测试（一段一段查到底卡在哪）、本机远程桌面。链路上写结论，下面「检查」里写每一项 */
export function useFrpChecks({ run }: FrpPage) {
  const [test, setTest] = useState<ToolStep[] | null>(null)
  const [rdp, setRdp] = useState<RdpReport | null>(null)
  return {
    test,
    rdp,
    runTest: () => run('test', (pw) => call(C.frpConnTest, { body: pw })).then((r) => r && setTest(r.steps)),
    runRdp: () => run('rdp', () => call(C.frpRdpCheck), false).then((r) => r && setRdp(r)),
  }
}

export type FrpChecks = ReturnType<typeof useFrpChecks>
