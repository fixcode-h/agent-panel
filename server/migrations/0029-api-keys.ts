import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { API_KEYS, keysOf, withoutKeys } from '../secrets/api-keys.ts'
import { secretStore } from '../secrets/store.ts'
import { DATA_FILES, readJson, writeJsonAtomic } from '../store.ts'
import type { Migration } from './index.ts'

type Raw = { apis?: unknown }
type RawApi = { id: string; apiKey: string }
const isApi = (a: unknown): a is RawApi =>
  !!a &&
  typeof a === 'object' &&
  typeof (a as RawApi).id === 'string' &&
  !!(a as RawApi).id &&
  typeof (a as RawApi).apiKey === 'string'

/**
 * 供应商（apis）的密钥从 settings.json 搬进加密存放（server/secrets/api-keys.ts）。
 * 文件里有明文就以它为准，加密存放里已经有的也换掉：可能是退回旧版本以后又填的。都空了就什么都不做，跑几遍都一样
 */
export const apiKeys: Migration = {
  version: 29,
  name: 'api-keys',
  older: () =>
    t('API 供应商的密钥：旧版本读不到，要重新填；还原升级前的备份就不用（那份备份里的密钥是原文，别发给别人）'),
  async run(ctx) {
    const file = path.join(ctx.dataDir, DATA_FILES['settings.json'])
    const s = (await readJson(file).catch(() => undefined)) as Raw | undefined
    if (!s || !Array.isArray(s.apis)) return
    const keys = keysOf(s.apis.filter(isApi))
    const n = Object.keys(keys).length
    if (!n) return
    try {
      // 存进去、从盘上解得回来才返回：到这里断电，明文还在，下次从头再来一遍
      await secretStore(ctx.dataDir).update(API_KEYS, keys)
    } catch (e) {
      // 不当成迁移失败：密钥文件坏了是用户要处理的，一直卡在这一版，后面的迁移就再也跑不了。
      // 明文原样留着，读设置时还会再搬（server/settings.ts）
      ctx.log(`供应商的密钥没能搬进加密存放，先留在设置文件里：${(e as Error).message}`)
      return
    }
    await ctx.backup(file)
    const apis = s.apis.map((a) => (isApi(a) ? withoutKeys([a], keys)[0] : a))
    await writeJsonAtomic(file, { ...s, apis }, false, 0o600)
    ctx.log(`${n} 个供应商的密钥搬进加密存放，设置文件里不再有原文`)
  },
}
