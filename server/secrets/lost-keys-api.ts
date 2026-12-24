import { Hono } from 'hono'
import { getSettings, retryLostKeys } from '../settings.ts'
import { lostApiKeys } from './api-keys.ts'

/** 哪几家供应商的密钥解不开、要重新填（契约 shared/api-contract/accounts.ts 的 lostKeys），挂在 /api/accounts 下 */
export function lostKeysApi() {
  return new Hono().get('/lost-keys', async (c) => {
    await getSettings()
    // 问的时候顺便再试一次：刚才只是文件被占着的，不让用户白填一遍
    await retryLostKeys()
    return c.json(lostApiKeys())
  })
}
