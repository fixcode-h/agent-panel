import type { BrokenPlugin } from '@shared/plugins/broken'
import { canUpgradeBroken } from '@shared/plugins/broken'
import { t } from '@shared/i18n'
import type { PluginSource } from '@shared/plugins/types'
import { isNewerPlugin, type PluginUpdate } from '@shared/plugins/version'
import type { MarketEntry, MarketResult } from './api'
import type { PluginRow } from './registry'

/**
 * 能不能升、升到哪一版：装着的插件和没加载起来的插件（BrokenPlugin）用同一套，卡片按钮、「已安装」标题的计数、
 * 一键更新都按它算。只有纯计算，不带界面，单测直接测
 */
export interface Upgradable {
  id: string
  /** 装着的版本；没加载起来、清单坏了的读不出来，为空 */
  version: string
  source?: PluginSource
}
export const upgradableRow = (r: PluginRow): Upgradable => ({
  id: r.manifest.id,
  version: r.manifest.version,
  source: r.source,
})

/** 这个插件在当前市场里的条目（从这个市场仓库装的才算） */
export function marketEntryOf(p: Upgradable, market?: MarketResult): MarketEntry | undefined {
  if (p.source?.kind !== 'github' || p.source.ref !== market?.repo) return undefined
  return market.plugins?.find((e) => e.id === p.id && !e.wrap)
}

/** 当前市场里有没有这个插件（不管从哪装的）：市场里没有时不能让人去「可安装」里找 */
const inMarket = (p: { id: string }, market?: MarketResult) => !!market?.plugins?.some((e) => e.id === p.id && !e.wrap)

/** 市场里的这一版值不值得换上：版本更新，或者装着的那份连版本都读不出来 */
const better = (latest: string, current: string) => !current || isNewerPlugin(latest, current)

/**
 * 能升到哪个版本：检查更新的结果优先；还没查完时，从当前市场列表里直接比版本
 * （市场仓库里的插件刷新市场就知道有没有新版本，不用等检查更新）
 */
export function upgradeFor(
  p: Upgradable,
  updates: Map<string, PluginUpdate>,
  market?: MarketResult,
): PluginUpdate | undefined {
  const u = updates.get(p.id)
  if (u) return u
  const entry = marketEntryOf(p, market)
  if (!entry || !better(entry.version, p.version)) return undefined
  return { id: p.id, current: p.version, latest: entry.version, install: { repo: market!.repo, id: p.id } }
}

/** 没加载起来的插件能升到哪个版本：要升级面板的、已经下线的换了也没用，不给 */
export const brokenUpgradeFor = (b: BrokenPlugin, updates: Map<string, PluginUpdate>, market?: MarketResult) =>
  canUpgradeBroken(b) && !b.wrap ? upgradeFor(b, updates, market) : undefined

/**
 * 没加载起来、检查更新又给不出新版的，能不能换成市场里的这一份：
 * - 压缩包装的、安装记录丢了的：没有上游可比，市场里有同一个插件的新版就能换；
 * - 包坏了的（断电后安装记录成了空文件、文件读不出来）：市场里同一版也行，重新装一份好的。
 * 要用户自己点、看过安装确认，所以不算「有新版本」、一键更新不碰；链接的本机目录是在开发，不提
 */
export function marketSwapFor(b: BrokenPlugin, market?: MarketResult): PluginUpdate | undefined {
  if (!canUpgradeBroken(b) || b.wrap || b.source?.kind === 'dir') return undefined
  const damaged = b.fix === 'package'
  if (b.source?.kind === 'github' && !(damaged && b.source.ref === market?.repo)) return undefined
  const entry = market?.plugins?.find((e) => e.id === b.id && !e.wrap)
  if (!entry || !(better(entry.version, b.version) || (damaged && entry.version === b.version))) return undefined
  return { id: b.id, current: b.version, latest: entry.version, install: { repo: market!.repo, id: b.id } }
}

/**
 * 「可安装」里还列不列这一项：装过的不重复列；没加载起来的由它自己的卡片给升级按钮，也不列——
 * 链接的本机目录、从别的仓库装的除外，它们的卡片给不了这个市场的版本，想换成市场版只能从这里装
 */
export const listedAsAvailable = (e: MarketEntry, rows: PluginRow[], broken: BrokenPlugin[], market: MarketResult) =>
  !rows.some((r) => r.manifest.id === e.id) &&
  !broken.some(
    (b) => b.id === e.id && (b.source?.kind === 'github' ? b.source.ref === market.repo : b.source?.kind !== 'dir'),
  )

/**
 * 没加载起来的卡片上那句「怎么办」：报错已经说了原因，这里只说下一步，并说明数据还在——
 * 以前卡片上唯一能点的是「删除」，用户会以为只能删了重装
 */
export function brokenAdvice(
  b: BrokenPlugin,
  upgrade?: PluginUpdate,
  swap?: PluginUpdate,
  market?: MarketResult,
): string {
  if (b.fix === 'retired') return t('没有新版可以升。它的数据还在，确定不要了再删。')
  if (b.fix === 'panel') return t('升级面板后它会自动恢复，不用重装；数据和参数都还在。')
  if (upgrade) return t('升级后数据和参数都保留。')
  if (b.fix === 'requires') return t('把依赖的插件装上或升级好，它会自动恢复，不用重装；数据和参数都还在。')
  if (b.wrap) return t('它是从 GitHub 链接包装的：重新包装一次就换上新的，数据和参数都保留。')
  if (swap)
    return swap.latest === b.version
      ? t('重新安装一次就换上一份好的，数据和参数都保留。')
      : t('插件市场里有新版，可以直接换成它，数据和参数都保留。')
  if (b.source?.kind === 'dir')
    return (
      t('它链接的是本机目录：在那边更新代码、重新构建，再点「重新链接」。') +
      (inMarket(b, market) ? t('想改用市场里的版本，从下面「可安装」装。') : '')
    )
  if (b.source?.kind === 'zip')
    return t('它是用压缩包装的：下载新版压缩包，从「其他方式安装」上传就会换掉旧版，数据和参数都保留。')
  if (b.fix === 'unsure') return t('先点上面的「刷新」看插件有没有新版本，没有就升级面板。数据和参数都还在，不用删。')
  return t('点上面的「刷新」看有没有新版本；还没有就先留着，等插件出新版再升级，数据和参数都还在。')
}
