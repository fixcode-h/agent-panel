import { canUpgradeBroken } from '../../shared/plugins/broken.ts'
import type { PluginSource } from '../../shared/plugins/types.ts'
import { isNewerPlugin, type PluginUpdate } from '../../shared/plugins/version.ts'
import type { BrokenEntry } from './broken.ts'
import { installable, readRepoVersion, type MarketEntry } from './github.ts'
import { readMarketCached } from './market-cache.ts'
import type { Installed } from './store.ts'
import { checkWrapUpdate } from './wrap/updates.ts'

/**
 * 检查插件更新：只看从 GitHub 装的插件（压缩包、本机目录没有上游可比；包装插件见 wrap/updates.ts）。
 * 同一个仓库只读一次插件目录（plugins.json）：插件在目录里就拿目录里的版本比，
 * 仓库没有插件目录（整个仓库是一个插件）就读安装时那个分支 / 子目录上的 plugin.json。
 * 某个仓库读不到（断网、限流）只记一条错误，不影响其他仓库。
 * 插件目录走市场缓存（server/plugins/market-cache.ts）：插件页「刷新」时先重读了市场，这里不再重复请求；
 * refresh 时连缓存一起重读。
 *
 * 没加载起来的插件（broken）也查：它们大多就是等升级的（面板去掉了它用的模块、依赖要的版本变了）。
 * 换了也没用的（要升级面板、已下线）不查；包装插件没加载起来时没有上一版的权限可比，不走自动升级，卡片上让用户重新包装。
 */
export async function checkPluginUpdates(list: Installed[], opts: { refresh?: boolean; broken?: BrokenEntry[] } = {}) {
  const github = [
    ...list.map((p) => ({ id: p.manifest.id, version: p.manifest.version, source: p.source, wrapped: p })),
    ...(opts.broken ?? [])
      .filter((b) => canUpgradeBroken(b) && !b.wrap)
      .map((b) => ({ id: b.id, version: b.version, source: b.source, wrapped: undefined })),
  ].filter((p): p is typeof p & { source: PluginSource } => p.source?.kind === 'github')
  const markets = new Map<string, Promise<MarketEntry[] | undefined>>()
  const updates: PluginUpdate[] = []
  const errors: { repo: string; error: string }[] = []
  await Promise.all(
    github.map(async (p) => {
      const repo = p.source.ref
      try {
        // 包装插件：上游仓库没有 plugin.json，按 wrap.track 比提交或 Release 标签
        if (p.wrapped?.manifest.wrap) {
          const u = await checkWrapUpdate(p.wrapped)
          if (u) updates.push(u)
          return
        }
        if (!markets.has(repo))
          markets.set(
            repo,
            readMarketCached(repo, { refresh: opts.refresh }).then((r) => r.plugins ?? undefined),
          )
        const market = await markets.get(repo)
        let latest: string | undefined
        let install: PluginUpdate['install']
        if (market) {
          latest = installable(market).find((e) => e.id === p.id)?.version
          install = { repo, id: p.id }
        } else {
          const ref = p.source.tag || 'HEAD'
          latest = await readRepoVersion(repo, ref, p.source.path)
          install = { repo, ref, path: p.source.path ?? '' }
        }
        // 版本读不出来的（清单坏了）：市场里有就能换上一份好的
        if (latest && (!p.version || isNewerPlugin(latest, p.version)))
          updates.push({ id: p.id, current: p.version, latest, install })
      } catch (e) {
        if (!errors.some((x) => x.repo === repo)) errors.push({ repo, error: (e as Error).message })
      }
    }),
  )
  return { updates, errors, checkedAt: new Date().toISOString() }
}
