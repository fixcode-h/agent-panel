/**
 * 设置里 CLI 的安装 / 更新 / 卸载（server/install.ts，挂在 /clis 下）：这里只有取消，其余在 ./clis.ts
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
