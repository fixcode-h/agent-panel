import { CLIS } from '@shared/clis'
import { CliSettings, type Settings } from '@shared/schema'
import { cliSettings, mergeCliEnv, splitCliEnv } from '@shared/settings'
import { joinArgs, splitArgs } from '@/lib/utils'

/** 设置里各个 CLI 那一页的草稿：结构，和设置里存的样子互相换算 */

const envToText = (env: CliSettings['env']) => env.map((e) => `${e.key}=${e.value}`).join('\n')
export const textToEnv = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => ({ key: l.slice(0, l.indexOf('=')).trim(), value: l.slice(l.indexOf('=') + 1) }))

/** 编辑中的 CLI 设置：参数和环境变量先按文本编辑，保存时再解析 */
export interface CliDraft extends Omit<CliSettings, 'extraArgs' | 'env'> {
  args: string
  /** 用户自己追加的环境变量（不含 CLI 定义里已有的键） */
  envText: string
  /** CLI 定义自带的环境变量里改过的值：键和定义里的同名，保存时写进 CliSettings.env 覆盖定义值 */
  envOverrides: Record<string, string>
}

export const toCliDrafts = (s: Settings): Record<string, CliDraft> =>
  Object.fromEntries(
    CLIS.map((c) => {
      const raw = s.clis[c.id]
      const eff = cliSettings(s, c.id)
      const own = CliSettings.parse(raw ?? {})
      // 定义自带的环境变量单独编辑（改过的值存成同名覆盖），自由编辑区只放用户自己加的键
      const env = splitCliEnv(c.env, own.env)
      return [
        c.id,
        {
          enabled: eff.enabled,
          command: raw?.command ?? '',
          defaultModel: eff.defaultModel,
          defaultEffort: eff.defaultEffort,
          tiers: CliSettings.shape.tiers.parse(raw?.tiers),
          permission: eff.permission,
          // 用户自己写的：API 模式和 CLI 定义自带的环境变量、参数不算（保存时会写回设置里）
          args: joinArgs(own.extraArgs),
          envText: envToText(env.extra),
          envOverrides: env.overrides,
          showLimits: eff.showLimits,
          autoCompact: eff.autoCompact,
          autoCompactSet: own.autoCompactSet,
          maxTurns: own.maxTurns,
          options: own.options,
          authMode: eff.authMode,
          apiId: eff.apiId,
          apiProtocol: eff.apiProtocol,
        },
      ]
    }),
  )

const tier = (x: CliSettings['tiers']['high']) => ({ ...x, model: x.model.trim() })

/** 草稿对应的设置 */
export const cliDraftValue = ({ args, envText, envOverrides, ...d }: CliDraft): CliSettings => ({
  ...d,
  command: d.command.trim(),
  defaultModel: d.defaultModel.trim(),
  tiers: { high: tier(d.tiers.high), medium: tier(d.tiers.medium), low: tier(d.tiers.low) },
  extraArgs: splitArgs(args),
  // 定义自带的环境变量改过的值存成同名覆盖，和自由添加的合成一份（同名以覆盖为准）
  env: mergeCliEnv(textToEnv(envText), envOverrides),
})
