/**
 * 走供应商的一次运行，出门前看地址和密钥齐不齐（开一轮、预热、小活、查模型目录、换备用都先问这里）。
 *
 * 不能让 CLI 自己去报：没有这家的密钥时，Claude Code 会拿登录着的账号令牌发给这家的地址；没有地址时，
 * 又会把这家的密钥发到它自己的官方地址。两种都是把一家的凭据交给另一家，用户只看到一个 401
 */
import { apiEnvNames } from '../../shared/accounts.ts'
import { apiBaseUrl, missingKey } from '../../shared/cli/api-vendors.ts'
import { getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { ownProvider } from '../../shared/providers/route.ts'
import type { Settings } from '../../shared/schema.ts'
import { runCliSettings, type AgentRun } from '../../shared/settings.ts'
import { lostKeyText } from '../secrets/api-keys.ts'
import { childEnv } from './process.ts'

/** 不能跑的原因，直接说给用户；没事时、用账号跑时是空串 */
export function apiNotReady(run: AgentRun, settings: Settings): string {
  const lost = lostKeyText(run.api, settings)
  if (lost || !run.api) return lost
  const cs = runCliSettings(settings, run)
  if (!cs.api) return ''
  const provider = cs.api.name
  // CLI 自己就绑着这一家、地址留空的老配置，一直是按 CLI 的官方地址跑的，照旧
  if (!apiBaseUrl(cs.api) && !ownProvider(settings, run.cli, run.api))
    return t('{provider} 还没填接口地址，请先填上（设置 → 模型）', { provider })
  if (!missingKey(cs.api)) return ''
  // 老用户可能把这一家的密钥写在 CLI 的环境变量里：换到别家时已经清空了（turnSettings），还有值就是给这一家的
  const env = childEnv(cs.env)
  if (apiEnvNames(getCli(run.cli)?.auth).key.some((name) => env[name])) return ''
  return t('{provider} 还没填密钥，请先填上（设置 → 模型）；这家不要密钥的话随便填一个', { provider })
}
