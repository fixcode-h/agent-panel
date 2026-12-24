/** 选不了供应商 / CLI 时说给用户的话：说清哪一项、去哪改（执行前报错、角色页和对话选择器上标红都用它） */
import { t } from '../i18n.ts'
import { getCli } from '../clis.ts'
import type { Settings } from '../settings-schema.ts'
import { bareModel } from './ref.ts'
import { clisForApi, type RunProblem, type RunRoute } from './route.ts'

const cliName = (id: string) => getCli(id)?.name ?? id

/** 供应商显示的名字：API 的名称；账号写「Codex 账号」；删掉了的返回空 */
export function providerName(provider: string, settings: Pick<Settings, 'apis'>) {
  if (provider.startsWith('account:')) {
    const def = getCli(provider.slice('account:'.length))
    return def ? t('{cli} 账号', { cli: def.name }) : ''
  }
  return settings.apis.find((a) => a.id === provider)?.name ?? ''
}

/** 改了这几句（中英文），shared/alerts.ts 的 isRunProblem 要跟着认得，shared/alerts.test.ts 会核对 */
export function problemText(p: RunProblem, settings: Pick<Settings, 'apis'>): string {
  const name = providerName(p.provider, settings)
  if (p.kind === 'provider-gone') return t('选的供应商已经删掉了，请重新选模型（设置 → 模型）')
  if (p.kind === 'model-gone')
    return t('{provider} 的模型列表里没有「{model}」了，请重新选模型，或在供应商里把它加回来', {
      provider: name,
      model: p.model,
    })
  if (p.kind === 'no-cli') return t('没有能跑 {provider} 的 Agent，请在供应商里指定用哪个 Agent', { provider: name })
  return t('{cli} 用不了 {provider}（接口协议对不上），请换一个 Agent 或换一家的模型', {
    cli: cliName(p.cli),
    provider: name,
  })
}

/**
 * 供应商有、但配到的 CLI 没装或停用了：说明白是谁、怎么办，不悄悄换成别的。
 * ready 是这台机器上装了而且启用的 CLI；空列表表示还没检测过（只按启用没启用判断）
 */
export function cliMissingText(
  route: Pick<RunRoute, 'cli' | 'api' | 'model'>,
  settings: Pick<Settings, 'apis'>,
  state: 'off' | 'missing',
  ready: readonly string[] = [],
): string {
  const cli = cliName(route.cli)
  const api = settings.apis.find((a) => a.id === route.api)
  // 不是走供应商的：保持原来那一句
  if (!api) return state === 'off' ? t('{cli} 在设置里被停用了', { cli }) : t('这台机器上没有装 {cli}', { cli })
  const others = clisForApi(api, bareModel(route.model))
    .filter((id) => id !== route.cli && ready.includes(id))
    .map(cliName)
    .join(t('、'))
  const x = { provider: api.name, cli, others, hint: getCli(route.cli)?.installHint ?? '' }
  if (state === 'off')
    return others
      ? t('{provider} 要用 {cli} 跑，但它在设置里被停用了。请启用它，或在这家供应商里改用 {others}', x)
      : t('{provider} 要用 {cli} 跑，但它在设置里被停用了，请在设置里启用它', x)
  return others
    ? t('{provider} 要用 {cli} 跑，但这台机器上没有装。请先安装（{hint}），或在这家供应商里改用 {others}', x)
    : t('{provider} 要用 {cli} 跑，但这台机器上没有装，请先安装：{hint}', x)
}
