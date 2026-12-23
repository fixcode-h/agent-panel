import { z } from 'zod'
import { Settings } from '../../shared/schema.ts'
import { AI_GENERAL_SETTINGS } from '../../shared/setting-fields/general.ts'
import { ActionError, defineAction } from './registry.ts'

/** 全局设置这一组 */

/**
 * AI 能读能改的设置：白名单。只放外观、超时、上限这类改错了也只影响体验的字段。
 * 不放的：密钥（apis、clis 的环境变量）、访问控制（requireToken）、
 * 面板会执行的路径（插件参数 plugins 里的可执行文件路径、shell）、请求发去哪里（proxy、webhook、modelCatalog）。
 * 用黑名单时新加的密钥字段默认就漏给了 AI（以前的联网搜索密钥、Blender 路径都这样漏过），所以新字段默认不可见
 */
export const VISIBLE_SETTINGS = [
  // 「常规」页的单项设置：给不给 AI 登记在 shared/setting-fields/general.ts（和范围、默认值写在一起）
  ...AI_GENERAL_SETTINGS,
  'convWait',
  'lowMemoryReleasePercent',
  'memorySampleSeconds',
  'defaultCli',
  'cliOrder',
  'appearance',
  'elementPicker',
  'usagePricingModel',
] as const satisfies readonly (keyof Settings)[]
const visible = new Set<string>(VISIBLE_SETTINGS) // 模块状态：常量，加载后不改

export const visibleSettings = (s: Settings) => Object.fromEntries(Object.entries(s).filter(([k]) => visible.has(k)))

export const settingsActions = [
  defineAction({
    name: 'settings.get',
    title: '读全局设置',
    description:
      '读面板的全局设置里 AI 可以看的那部分（外观、超时、上限等；密钥、访问控制、网络地址、可执行路径不给）。改之前先读，确认字段名和现在的值。',
    level: 'read',
    input: z.object({}),
    run: async (_a, ctx) => visibleSettings((await ctx.api('GET', '/settings')) as Settings),
  }),
  defineAction({
    name: 'settings.set',
    title: '改全局设置',
    description:
      '改全局设置的若干项：patch 只写要改的字段（对象会逐层合并，数组整个替换），字段名用 settings.get 读到的；值写 null 是恢复默认。保存后开着的设置窗口会跟着变。只能改 settings.get 读得到的字段；密钥、访问控制、网络地址、可执行路径不能改。',
    level: 'write',
    input: z.object({ patch: z.record(z.string(), z.unknown()).describe('要改的字段，例如 {"backgroundLimit": 32}') }),
    run: async (a, ctx) => {
      const unknown = Object.keys(a.patch).filter((k) => !(k in Settings.shape))
      if (unknown.length) throw new ActionError(`没有这些设置：${unknown.join('、')}`)
      const bad = Object.keys(a.patch).filter((k) => !visible.has(k))
      if (bad.length) throw new ActionError(`这些设置不能由 AI 改：${bad.join('、')}，请用户自己在设置里改`)
      const saved = (await ctx.api('PATCH', '/settings', a.patch)) as Settings
      return Object.fromEntries(Object.keys(a.patch).map((k) => [k, (saved as Record<string, unknown>)[k]]))
    },
  }),
]
