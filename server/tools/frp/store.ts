/**
 * 「远程桌面（frp）」的配置和保密项。
 *
 * 配置（不含任何密码）写数据目录 frp/config.json；保密项走 server/secrets（AES-256-GCM，不进导出备份），
 * 命名空间 tool:frp。网页只拿到「设没设」和末 4 位，原文不出服务端（设计稿第 4 节）。
 */
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { DATA_DIR } from '../../store.ts'
import { getSecret, setSecret } from '../../secrets/store.ts'
import { FrpConfig, type FrpConfigSave } from '../../../shared/tools/frp/schema.ts'
import { defaultMappings } from '../../../shared/tools/frp/config.ts'
import { toolConfig } from '../config-file.ts'
import { readableKey } from './keygen.ts'

export const FRP_DIR = path.join(DATA_DIR, 'frp')
const NS = 'tool:frp'

const config = toolConfig({
  file: path.join(FRP_DIR, 'config.json'),
  schema: FrpConfig,
  scope: 'frp',
  // 第一次打开：默认一条远程桌面
  initial: () => {
    const c = FrpConfig.parse({})
    return { ...c, mappings: defaultMappings(c.portStart) }
  },
})
export const loadConfig = config.load
/** 改一部分再存：部署后记版本、记指纹这类 */
export const patchConfig = config.patch
export const configNotice = config.notice

export type SecretKey = 'sshPassword' | 'sshPrivateKey' | 'frpToken' | 'aliyunSecret'

export const secret = (k: SecretKey) => getSecret(NS, k)
export const putSecret = (k: SecretKey, v: string) => setSecret(NS, k, v)

// 模块状态：缓存，上次核对过的面板密钥；整份状态推得很频繁，不用每次都解析一遍
let checked = { key: '', ok: true }

/**
 * 存着的面板密钥。以前生成时没核对，约三百把里有一把是坏的（keygen.ts）：当成没有，用户输密码才登得上、
 * 能重新装一把；bad 让页面说清为什么又要输密码
 */
export async function panelKey(): Promise<{ key: string; bad: boolean }> {
  const key = await secret('sshPrivateKey')
  if (!key) return { key, bad: false }
  if (checked.key !== key) checked = { key, ok: await readableKey(key) }
  return checked.ok ? { key, bad: false } : { key: '', bad: true }
}

/** frp 令牌：没有就生成一个（48 位十六进制） */
export async function ensureToken() {
  const cur = await secret('frpToken')
  if (cur) return cur
  const tok = randomBytes(24).toString('hex')
  await putSecret('frpToken', tok)
  return tok
}

export const newToken = async () => {
  const tok = randomBytes(24).toString('hex')
  await putSecret('frpToken', tok)
  return tok
}

/** 网页保存：配置照存；密码只在「记住密码」方式下进加密区，换成别的方式就清掉 */
export async function applySave(body: FrpConfigSave) {
  const c = body.config
  if (body.clearPassword || c.auth !== 'savedPassword') await putSecret('sshPassword', '')
  else if (body.password) await putSecret('sshPassword', body.password)
  if (body.clearAliyunSecret) await putSecret('aliyunSecret', '')
  else if (body.aliyunSecret?.trim()) await putSecret('aliyunSecret', body.aliyunSecret.trim())
  return config.update((prev) => {
    // 改了服务器地址：旧指纹、找到的实例不再对得上
    if (prev.host !== c.host || prev.sshPort !== c.sshPort) {
      c.hostKey = ''
      // 从阿里云下拉里选的服务器带着新的实例，留着；手填的新地址才清掉旧实例
      if (c.aliyun.instanceId === prev.aliyun.instanceId)
        c.aliyun = { ...c.aliyun, regionId: '', instanceId: '', securityGroupId: '', kind: '' }
      c.deployed = {}
    } else {
      // 指纹和部署结果只由服务端写，网页带回来的不算
      c.hostKey = prev.hostKey
      c.deployed = prev.deployed
    }
    return c
  })
}

const tail4 = (s: string) => (s.length > 8 ? s.slice(-4) : s ? '••••' : '')

export async function secretFlags() {
  const [pw, key, tok, ali] = await Promise.all([
    secret('sshPassword'),
    panelKey(),
    secret('frpToken'),
    secret('aliyunSecret'),
  ])
  return {
    password: !!pw,
    panelKey: !!key.key,
    panelKeyBad: key.bad,
    tokenTail: tail4(tok),
    aliyunSecretTail: tail4(ali),
  }
}
