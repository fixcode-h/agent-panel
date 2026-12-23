/** 哪些「名字 → 值」算密钥、遮过的换不回原文时怎么报：设置（./settings.ts）和 MCP 工具（./mcp.ts）共用 */
import { t } from '../../shared/i18n.ts'
import { SECRET_RES } from '../hooks/validate.ts'

/** 按名字认：API_KEY、AUTH_TOKEN、SECRET_ACCESS_KEY……；MAX_OUTPUT_TOKENS 这种个数不是（TOKENS 不算 TOKEN） */
export const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|COOKIE)(_|$)/i
/** 按内容认：带账号密码的地址（代理常这么写） */
const URL_LOGIN = /:\/\/[^/\s:@]+:[^/\s@]+@/

/** 内容本身就像密钥：带账号密码的地址、sk- / ghp_ 这类有固定开头的 */
export const secretText = (value: string) => URL_LOGIN.test(value) || SECRET_RES.some((re) => re.test(value))

/** 环境变量的值要不要遮：代理地址、开关、上限这些用户要看着改，只遮像密钥的 */
export function secretEnv(key: string, value: string): boolean {
  if (/^(\d+|true|false)$/i.test(value.trim())) return false
  return SECRET_NAME.test(key) || secretText(value)
}

/** 遮过的密钥对不上存着的任何一个：是用户能处理的事，接口按 400 回，写清重新填哪一个 */
export class SecretLost extends Error {
  constructor(name: string) {
    super(t('请重新填一遍「{name}」的密钥：现在只有末四位，对不上存着的任何一个', { name }))
  }
}
