/**
 * 「远程桌面（frp）」的配置和保密项。
 *
 * 配置（不含任何密码）写数据目录 frp/config.json；保密项走 server/secrets（AES-256-GCM，不进导出备份），
 * 命名空间 tool:frp。网页只拿到「设没设」和末 4 位，原文不出服务端（设计稿第 4 节）。
 */
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { DATA_DIR, writeJsonAtomic } from '../../store.ts'
import { getSecret, setSecret } from '../../secrets/store.ts'
import { FrpConfig, type FrpConfigSave } from '../../../shared/tools/frp/schema.ts'
import { defaultMappings } from '../../../shared/tools/frp/config.ts'

export const FRP_DIR = path.join(DATA_DIR, 'frp')
const FILE = path.join(FRP_DIR, 'config.json')
const NS = 'tool:frp'

export type SecretKey = 'sshPassword' | 'sshPrivateKey' | 'frpToken' | 'aliyunSecret'

export const secret = (k: SecretKey) => getSecret(NS, k)
export const putSecret = (k: SecretKey, v: string) => setSecret(NS, k, v)

export async function loadConfig(): Promise<FrpConfig> {
  const raw = await readFile(FILE, 'utf8').catch(() => '')
  let data: unknown = {}
  try {
    data = raw ? JSON.parse(raw) : {}
  } catch {
    data = {}
  }
  const c = FrpConfig.parse(data)
  // 第一次打开：默认一条远程桌面
  if (!raw) c.mappings = defaultMappings(c.portStart)
  return c
}

// 模块状态：排队，同时两次保存读改写会丢一次
let queue: Promise<unknown> = Promise.resolve()
export function saveConfig(c: FrpConfig) {
  const p = queue.then(() => writeJsonAtomic(FILE, FrpConfig.parse(c), false, 0o600))
  queue = p.catch(() => {})
  return p
}

/** 改一部分再存：部署后记版本、记指纹这类 */
export async function patchConfig(fn: (c: FrpConfig) => void) {
  const c = await loadConfig()
  fn(c)
  await saveConfig(c)
  return c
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
  // 改了服务器地址：旧指纹、找到的实例不再对得上
  const prev = await loadConfig()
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
  await saveConfig(c)
  return c
}

const tail4 = (s: string) => (s.length > 8 ? s.slice(-4) : s ? '••••' : '')

export async function secretFlags() {
  const [pw, key, tok, ali] = await Promise.all([
    secret('sshPassword'),
    secret('sshPrivateKey'),
    secret('frpToken'),
    secret('aliyunSecret'),
  ])
  return { password: !!pw, panelKey: !!key, tokenTail: tail4(tok), aliyunSecretTail: tail4(ali) }
}
