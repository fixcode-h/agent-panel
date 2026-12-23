import path from 'node:path'
import { readJson, writeJsonAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 生图只用一个插件（用户 2026-12-10）：面板设置里的 imageGen（Codex 生图的 CLI / 模型 / 并发、本机 ComfyUI）整段删掉；
 * 原画还原的门槛 designRestore 挪进 UI 设计插件的设置（plugins["ui-design"].config 的 posPx / posRatio / assetSim / parts），
 * 只搬用户改过的值（和默认一样的不写，插件按默认取）。重复跑时两个字段都已经没了，不动
 */
const DEFAULTS: Record<string, number | boolean> = { posPx: 2, posRatio: 0.95, assetSim: 0.92, parts: true }

export function liftImageSettings(s: Record<string, unknown>): string[] {
  const moved: string[] = []
  const restore = s.designRestore
  if (restore && typeof restore === 'object') {
    const plugins = (s.plugins && typeof s.plugins === 'object' ? s.plugins : {}) as Record<string, any>
    const ui = (plugins['ui-design'] ??= { enabled: false, config: {} })
    ui.config = ui.config && typeof ui.config === 'object' ? ui.config : {}
    for (const [k, def] of Object.entries(DEFAULTS)) {
      const v = (restore as Record<string, unknown>)[k]
      if (typeof v !== typeof def || v === def || k in ui.config) continue
      ui.config[k] = v
      moved.push(k)
    }
    s.plugins = plugins
  }
  delete s.designRestore
  delete s.imageGen
  return moved
}

export const imageSettingsToPlugins: Migration = {
  version: 18,
  name: 'image-settings-to-plugins',
  older: () => t('生图设置和原画还原的门槛：旧版本按默认值'),
  async run(ctx) {
    const file = path.join(ctx.dataDir, 'settings.json')
    const s = (await readJson(file).catch(() => undefined)) as Record<string, unknown> | undefined
    if (!s || typeof s !== 'object' || (!('designRestore' in s) && !('imageGen' in s))) return
    await ctx.backup(file)
    const moved = liftImageSettings(s)
    await writeJsonAtomic(file, s)
    ctx.log(`去掉面板的生图设置${moved.length ? `，原画还原门槛搬进 UI 设计插件：${moved.join('、')}` : ''}`)
  },
}
