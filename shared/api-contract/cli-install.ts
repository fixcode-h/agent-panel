/**
 * 设置里 CLI 的安装 / 更新 / 卸载（server/install.ts，挂在 /clis 下）：先只有取消走契约，其余接口还在 web/src/lib/api.ts 手写
 */
import { z } from 'zod'
import { endpoint } from './define.ts'

export const cliInstallContract = {
  /** 取消进行中的操作：停掉下载和正在跑的命令，结果照常经 /clis/jobs/:jobId 取回 */
  cancel: endpoint({
    method: 'POST',
    path: '/clis/jobs/:jobId/cancel',
    body: z.object({}),
    res: z.object({ ok: z.boolean() }),
  }),
}
