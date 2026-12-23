import { useEffect, useState } from 'react'
import { ArrowUpCircle, Loader2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { BrokenPlugin } from '@shared/plugins/broken'
import { Button } from '@/components/ui/button'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { Group } from '@/components/settings/parts'
import type { InstallPreview } from './api'
import { BrokenCard } from './BrokenCard'
import { InstallConfirm } from './InstallConfirm'
import { MarketBar } from './MarketBar'
import { MarketTile } from './MarketTile'
import { PluginCard } from './PluginCard'
import { openMarket, useMarket } from './market'
import { loadPlugins, usePlugins, type PluginRow } from './registry'
import { usePluginUpdates } from './updates'
import { updateAll, useUpdatingAll } from './update-all'
import { brokenUpgradeFor, listedAsAvailable, upgradableRow, upgradeFor } from './upgrade'
import { WrapDialog } from './WrapDialog'

/**
 * 设置 →「插件」（ADR 0059）：一份卡片列表，分「已安装」和「可安装」两段，装过的不在市场里重复出现。
 * 已安装的卡片上直接开关、进参数、升级；可安装的是当前插件市场里还没装的。
 * 市场结果服务端缓存着，打开只显示缓存，不自动去 GitHub（市场和检查更新都等用户点「刷新」）；顶上一行换市场仓库、刷新、其他方式安装。
 * 安装一律先预览：服务端下载、校验好清单，弹窗写明来源、版本、会不会在本机运行代码，用户确认后才写进去。
 */
export function PluginsSection() {
  const { rows, broken, loaded } = usePlugins()
  const { result, error } = useMarket()
  const [preview, setPreview] = useState<InstallPreview>()
  useEffect(() => void loadPlugins().catch(() => {}), [])
  useEffect(() => void openMarket(), [])
  const available = result ? (result.plugins ?? []).filter((e) => listedAsAvailable(e, rows, broken, result)) : []
  return (
    <>
      <p className="text-body leading-relaxed text-subtle">
        {t(
          '插件给面板加上一组能力（工具、技能、角色、工作流、页面），装在数据目录里，可以随时关掉或删除，删掉后面板其他功能不受影响。',
        )}
      </p>
      <MarketBar onPreview={setPreview} />
      <WrapDialog />
      <Group title={t('已安装')} plain aside={<InstalledAside rows={rows} broken={broken} />}>
        {!loaded ? (
          <p className="text-body text-subtle">{t('读取中…')}</p>
        ) : rows.length + broken.length ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {rows.map((r) => (
              <PluginCard key={r.manifest.id} row={r} onPreview={setPreview} />
            ))}
            {broken.map((b) => (
              <BrokenCard key={b.id} broken={b} onPreview={setPreview} />
            ))}
          </div>
        ) : (
          <EmptyPanel as="div" size="md" className="text-body text-subtle">
            {t('还没有安装插件。从下面挑一个，或者用「其他方式安装」上传插件压缩包。')}
          </EmptyPanel>
        )}
      </Group>
      <Group
        title={t('可安装')}
        plain
        aside={result?.plugins && !result.unchecked && <span>· {available.length}</span>}
      >
        {!result ? (
          error ? (
            <p className="text-xs break-all text-danger">{error}</p>
          ) : (
            <p className="text-body text-subtle">{t('读取中…')}</p>
          )
        ) : result.unchecked ? (
          <p className="pl-1 text-body text-subtle">{t('还没读取插件市场，点上面的「刷新」从 GitHub 读取。')}</p>
        ) : result.plugins === null ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <MarketTile repo={result.repo} onPreview={setPreview} />
          </div>
        ) : available.length ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {available.map((e) => (
              <MarketTile key={e.id} repo={result.repo} entry={e} onPreview={setPreview} />
            ))}
          </div>
        ) : (
          <p className="pl-1 text-body text-subtle">
            {result.plugins.length ? t('这个市场里的插件都装好了。') : t('这个仓库的插件目录是空的。')}
          </p>
        )}
        {result && error && <p className="mt-2 text-xs break-all text-danger">{error}</p>}
      </Group>
      <InstallConfirm preview={preview} onClose={() => setPreview(undefined)} />
    </>
  )
}

/** 「已安装」标题后面：个数，有新版本时写几个（没加载起来的也算，它们最需要更新） */
function InstalledAside({ rows, broken }: { rows: PluginRow[]; broken: BrokenPlugin[] }) {
  const { updates } = usePluginUpdates()
  const { result } = useMarket()
  const list = [
    ...rows.flatMap((r) => upgradeFor(upgradableRow(r), updates, result) ?? []),
    ...broken.flatMap((b) => brokenUpgradeFor(b, updates, result) ?? []),
  ]
  const running = useUpdatingAll()
  return (
    <>
      <span>· {rows.length + broken.length}</span>
      {!!list.length && (
        <span className="font-normal text-accent-text">· {t('{n} 个有新版本', { n: list.length })}</span>
      )}
      {/* 一键更新：不弹确认，直接下载换上；每张卡片上显示进度，失败的在卡片上写原因 */}
      {(!!list.length || running) && (
        <Button
          variant="link"
          className="ml-1 font-normal"
          disabled={running}
          onClick={() => void updateAll(list)}
          data-plugin-update-all
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpCircle className="h-3.5 w-3.5" />}
          {running ? t('正在更新…') : t('一键更新')}
        </Button>
      )}
    </>
  )
}
