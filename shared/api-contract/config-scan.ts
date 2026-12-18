/**
 * 配置安全扫描的接口契约（写法见 ./define.ts；服务端 server/config-scan.ts 的 /config-scan/*）。
 */
import { z } from 'zod'
import { endpoint } from './define.ts'

export const configScanContract = {
  /** 「这条没问题」：按规则、文件和命中的片段记下，scope 是这条发现属于哪个插件、Skill、项目 */
  ignore: endpoint({
    method: 'POST',
    path: '/config-scan/ignore',
    body: z.object({ rule: z.string(), file: z.string(), snippet: z.string(), scope: z.string() }),
    res: z.looseObject({ ok: z.literal(true) }),
  }),
}
