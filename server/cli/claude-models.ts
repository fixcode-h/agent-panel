import type { CliModel } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'
import { claudeControl } from './claude-control.ts'

/**
 * Claude Code 没有列模型的命令，但控制协议的 initialize 回复里带着 /model 菜单的那份列表（models），
 * 和交互界面同一个来源：按登录的账号（订阅档位）、settings.json 的 availableModels 过滤过。
 */
export async function claudeListModels(command: string, env: NodeJS.ProcessEnv, efforts: string[]) {
  const res = await claudeControl(command, env, { subtype: 'initialize' }, t('Claude Code 没有返回模型列表'))
  return parseClaudeModels(res?.models, efforts)
}

/**
 * initialize 回复里的 models：value 是 /model 里的选项（default、opus、fable……），resolvedModel 是它现在对应的具体型号。
 * 面板按具体型号列（别名会随版本换型号，任务记录里要看得出用的是哪个），同一个型号只留一条；
 * default 那条不单列，只用来标出默认模型
 */
export function parseClaudeModels(list: unknown, efforts: string[]): CliModel[] {
  if (!Array.isArray(list)) return []
  const items = list.filter((m): m is Record<string, any> => !!m && typeof m.value === 'string')
  const def = items.find((m) => m.value === 'default')
  const defaultId = def?.resolvedModel || undefined
  const out: CliModel[] = []
  // default 放最后：别的选项里有同一个型号时用那条的名字和说明
  for (const m of [...items.filter((x) => x !== def), ...(def ? [def] : [])]) {
    const id = String(m.resolvedModel || m.value)
    if (out.some((x) => x.id === id)) continue
    // 说明写成「Opus 5.5 · Best for … · $4/$20 per Mtok」：第一段当显示名，其余是说明；default 那条第一段是一句话，用型号
    const parts = String(m.description ?? '').split(' · ')
    const label = m === def ? id : parts[0] || m.displayName || id
    const levels: string[] = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels : []
    const own = [...(m.supportsThinkingOff ? ['off'] : []), ...levels].filter((e) => efforts.includes(e))
    out.push({
      id,
      label,
      description: parts.slice(1).join(' · ') || undefined,
      ...(m.supportsEffort === false ? { efforts: [] } : own.length ? { efforts: own } : {}),
      ...(id === defaultId ? { isDefault: true } : {}),
      // 快速模式（/fast）：initialize 的回复按模型标 supportsFastMode，只有 Opus 这类大模型能开
      ...(m.supportsFastMode ? { fast: {} } : {}),
    })
  }
  return out
}
