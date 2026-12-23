import { useState } from 'react'
import { ArrowUpCircle, Check, Clock, Loader2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { BrokenPlugin } from '@shared/plugins/broken'
import type { PluginUpdate } from '@shared/plugins/version'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { pluginApi, type InstallPreview } from './api'
import { useMarket } from './market'
import type { PluginRow } from './registry'
import { usePluginUpdates } from './updates'
import { brokenUpgradeFor, marketEntryOf, upgradableRow, upgradeFor } from './upgrade'
import { openWrap } from './wrap-state'

export const useMarketEntry = (row: PluginRow) => marketEntryOf(upgradableRow(row), useMarket().result)

/** 能升到哪个版本（怎么算见 ./upgrade.ts）：装着的插件、没加载起来的插件各一个 */
export const useUpgrade = (row: PluginRow) =>
  upgradeFor(upgradableRow(row), usePluginUpdates().updates, useMarket().result)
export const useBrokenUpgrade = (b: BrokenPlugin) => brokenUpgradeFor(b, usePluginUpdates().updates, useMarket().result)

/** 卡片底部的「升级到 vX」：先下载新版本、弹安装确认（写明会不会运行代码），确认后换上，参数和插件数据保留 */
export function UpgradeButton({
  id,
  version,
  upgrade: u,
  label,
  onPreview,
}: {
  id: string
  /** 现在装着的版本：一键更新装好后显示「已更新到」用 */
  version: string
  upgrade?: PluginUpdate
  /** 不写就是「升级到 vX」 */
  label?: string
  onPreview?: (p: InstallPreview) => void
}) {
  const step = usePluginUpdates().bulk.get(id)
  const [busy, setBusy] = useState(false)
  // 一键更新排着队、正在装时，卡片上显示进度（BulkStepLine），不再给单独升级的按钮；失败了留着按钮好重试。
  // 装好之后又查到更新的版本（之后又发了版再点「刷新」）时，「已更新到」让位给升级按钮，不然顶上数着有新版本、卡片上却找不到
  if (step && (step.status === 'waiting' || step.status === 'updating'))
    return <BulkStepLine status={step.status} to={step.to} />
  if (step?.status === 'done' && !u) return <BulkStepLine status="done" to={version} />
  if (!u || !onPreview) return null
  const upgrade = async () => {
    // 包装插件的升级走包装预览：只列新增发现和权限变化（ADR 0068）
    if (u.install.wrap) return openWrap({ url: u.install.repo, update: true })
    setBusy(true)
    try {
      onPreview(await pluginApi.fromGithub(u.install))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button size="sm" onClick={() => void upgrade()} disabled={busy} data-plugin-update={u.id}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpCircle className="h-3.5 w-3.5" />}
      {label ?? t('升级到 v{v}', { v: u.latest })}
    </Button>
  )
}

/** 一键更新时卡片上的进度：排队、正在更新、已更新 */
function BulkStepLine({ status, to }: { status: 'waiting' | 'updating' | 'done'; to: string }) {
  const Icon = status === 'done' ? Check : status === 'updating' ? Loader2 : Clock
  return (
    <span
      className={cn(
        'inline-flex h-8 items-center gap-1.5 px-1 text-body',
        status === 'done' ? 'text-success' : 'text-subtle',
      )}
      data-plugin-bulk={status}
    >
      <Icon className={cn('h-3.5 w-3.5', status === 'updating' && 'animate-spin')} />
      {status === 'done'
        ? t('已更新到 v{v}', { v: to })
        : status === 'updating'
          ? t('正在更新到 v{v}…', { v: to })
          : t('等待更新到 v{v}', { v: to })}
    </span>
  )
}

/** 一键更新失败的原因，显示在卡片的错误行（和开关、删除的错误同一处） */
export function useBulkError(id: string) {
  const step = usePluginUpdates().bulk.get(id)
  if (step?.status === 'skipped') return t('没有自动更新到 v{v}：{error}', { v: step.to, error: step.error ?? '' })
  return step?.status === 'failed' ? t('更新到 v{v} 失败：{error}', { v: step.to, error: step.error ?? '' }) : ''
}
