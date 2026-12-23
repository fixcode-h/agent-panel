import { useState } from 'react'
import { ArrowUpCircle, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { BrokenPlugin } from '@shared/plugins/broken'
import { useNav } from '@/lib/data'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { pluginApi, type InstallPreview } from './api'
import { pluginIcon } from './icon'
import { useMarket } from './market'
import { UpgradeButton, useBrokenUpgrade, useBulkError } from './PluginUpdates'
import { RemovePluginDialog } from './RemovePluginDialog'
import { sourceLabel } from './source-label'
import { brokenAdvice, marketSwapFor } from './upgrade'
import { openWrap } from './wrap-state'

/**
 * 装着但没加载起来的插件（和这个面板不兼容、缺依赖、包坏了）。主按钮是能让它恢复的那一个——升级插件、换成市场里的新版、
 * 升级面板、重新链接、重新包装，都走正常的安装流程，插件数据和参数保留；没有能点的就用一句话写清下一步。
 * 删除是次要按钮，和正常卡片同一个确认框：它的数据没有回收站
 */
export function BrokenCard({ broken: b, onPreview }: { broken: BrokenPlugin; onPreview: (p: InstallPreview) => void }) {
  const { openSettings } = useNav()
  const { result } = useMarket()
  const [removing, setRemoving] = useState(false)
  const upgrade = useBrokenUpgrade(b)
  const swap = marketSwapFor(b, result)
  const bulkError = useBulkError(b.id)
  const Icon = pluginIcon(b.icon)
  return (
    <Card padding="md" className="flex flex-col gap-2" data-plugin-broken={b.id}>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-danger/10 text-danger">
          <Icon className="h-4.5 w-4.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-prose font-semibold">{b.name}</span>
            {b.version && <Badge>v{b.version}</Badge>}
            <Badge tone="danger">{t('没有加载')}</Badge>
          </div>
          <p className="truncate text-xs text-subtle" title={sourceLabel(b.source)}>
            {sourceLabel(b.source)}
          </p>
        </div>
      </div>
      <p className="text-xs [overflow-wrap:anywhere] text-danger">{b.error}</p>
      {bulkError && <p className="text-xs [overflow-wrap:anywhere] text-danger">{bulkError}</p>}
      <p className="text-body leading-relaxed text-muted">{brokenAdvice(b, upgrade, swap, result)}</p>
      <div className="mt-auto flex items-center gap-1 pt-1">
        <UpgradeButton
          id={b.id}
          version={b.version}
          upgrade={upgrade ?? swap}
          // 原因里会同时提到面板和插件，按钮写明升的是插件
          label={
            upgrade
              ? t('升级插件到 v{v}', { v: upgrade.latest })
              : swap &&
                (swap.latest === b.version
                  ? t('重新安装 v{v}', { v: swap.latest })
                  : t('换成市场里的 v{v}', { v: swap.latest }))
          }
          onPreview={onPreview}
        />
        {(b.fix === 'panel' || (b.fix === 'unsure' && !upgrade && !swap)) && (
          <Button size="sm" onClick={() => openSettings('update')}>
            <ArrowUpCircle className="h-3.5 w-3.5" />
            {t('去升级面板')}
          </Button>
        )}
        {b.wrap && b.fix !== 'panel' && b.fix !== 'requires' && (
          <Button size="sm" onClick={() => openWrap({ url: b.wrap! })}>
            <RotateCcw className="h-3.5 w-3.5" />
            {t('重新包装')}
          </Button>
        )}
        {b.source?.kind === 'dir' && b.fix !== 'panel' && b.fix !== 'requires' && b.fix !== 'retired' && (
          <RelinkButton dir={b.source.ref} onPreview={onPreview} />
        )}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setRemoving(true)}>
          <Trash2 className="h-3.5 w-3.5" />
          {t('删除')}
        </Button>
      </div>
      <RemovePluginDialog
        id={b.id}
        name={b.name}
        source={b.source}
        hint={b.fix === 'retired' ? undefined : t('只是想让它恢复的话不用删：升级、重装都会保留它的数据。')}
        open={removing}
        onClose={() => setRemoving(false)}
      />
    </Card>
  )
}

/** 链接的本机目录：重新读一遍那边的清单，对了就弹安装确认；还不对就提示原因 */
function RelinkButton({ dir, onPreview }: { dir: string; onPreview: (p: InstallPreview) => void }) {
  const [busy, setBusy] = useState(false)
  const relink = async () => {
    setBusy(true)
    try {
      onPreview(await pluginApi.fromDir(dir))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button size="sm" disabled={busy} onClick={() => void relink()}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
      {t('重新链接')}
    </Button>
  )
}
