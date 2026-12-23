import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 远程桌面（frp）「面板打开时自动连接」改成默认关（用户 2026-12-11：「我要的就是不要默认启动 frpc」）。
 * 以前默认开，保存过配置的都把 true 写进了文件，只改默认值管不到它们，这里关掉一次；之后用户自己打开的照常保留（迁移只跑一次）
 */
export const frpAutoConnectOff: Migration = {
  version: 21,
  name: 'frp-auto-connect-off',
  older: () => t('远程桌面（frp）打开面板时自动连接：保持关着，旧版本里要用就再打开'),
  async run(ctx) {
    const file = path.join(ctx.dataDir, 'frp', 'config.json')
    const raw = await readFile(file, 'utf8').catch(() => '')
    if (!raw) return
    let c: Record<string, unknown>
    try {
      c = JSON.parse(raw)
    } catch {
      return
    }
    if (!c || typeof c !== 'object' || c.autoConnect === false) return
    c.autoConnect = false
    await writeFile(file, JSON.stringify(c, null, 2), { mode: 0o600 })
    ctx.log('远程桌面（frp）的「面板打开时自动连接」已关掉（默认改成关）')
  },
}
