import type { ConfigFinding } from '@shared/config-scan'
import { configScanContract } from '@shared/api-contract/config-scan'
import { call } from './api/call'

/** 配置安全扫描（server/config-scan.ts）：点「这条没问题」后不再出现；scope 是这条发现属于哪个插件、Skill、项目 */
export const configScanApi = {
  ignore: (f: Pick<ConfigFinding, 'rule' | 'file' | 'snippet'>, scope: string) =>
    call(configScanContract.ignore, { body: { rule: f.rule, file: f.file, snippet: f.snippet, scope } }),
}
