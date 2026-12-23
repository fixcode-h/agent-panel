import { t } from '../i18n.ts'
import type { PluginManifest } from './types.ts'
import { comparePluginVersions } from './version.ts'

/**
 * 加载得了、但有一块功能这个面板已经不支持的旧插件。不拒载（别的功能照样能用），插件卡片上写清先升级。
 * 面板去掉一个只有旧版本在用的能力时在这里加一行；整个加载不了的走 broken.ts
 */
const OUTDATED: { id: string; from: string; below: string; why: () => string }[] = [
  {
    // 子对话请父对话代跑测试脚本（ADR 0093，2026-12-23 去掉）：只有 UE 插件 0.85.0 到 0.85.2 用过
    id: 'ue',
    from: '0.85.0',
    below: '0.86.0',
    why: () => t('这个版本太旧：子对话的游戏测试要转给父对话跑，面板不再支持。先升级插件，新版直接在子对话里跑'),
  },
]

/** 这个插件要先升级吗：要就返回给用户看的说明，不用返回空串 */
export const outdatedPluginNote = (m: Pick<PluginManifest, 'id' | 'version'>) =>
  OUTDATED.find(
    (x) =>
      x.id === m.id && comparePluginVersions(m.version, x.from) >= 0 && comparePluginVersions(m.version, x.below) < 0,
  )?.why() ?? ''

/** 旧插件还在调 ctx.askParent 时回给 Agent 的话（server/plugins/mcp.ts）：说清该升级谁，别让它换办法硬试 */
export const retiredAskParent = (plugin: string) =>
  `插件「${plugin}」的版本太旧，面板已经不支持把事情转给父对话：先升级插件（设置 → 插件），升级后直接在这个对话里跑。把这句话告诉用户，不要换别的办法绕过去；不依赖它的事先接着做`
