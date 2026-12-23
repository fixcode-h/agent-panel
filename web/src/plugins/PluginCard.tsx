import { useState } from 'react'
import {
  ExternalLink,
  Loader2,
  MoreHorizontal,
  Package,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react'
import { t } from '@shared/i18n'
import { deprecatedModulesNote } from '@shared/plugins/host-modules-check'
import { outdatedPluginNote } from '@shared/plugins/outdated'
import { useNav } from '@/lib/data'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { Switch } from '@/components/ui/switch'
import { pluginApi, type InstallPreview, type KeptItem, type RemovalPreview } from './api'
import { UpgradeButton, useBulkError, useMarketEntry, useUpgrade } from './PluginUpdates'
import { PluginContributions } from './PluginContributions'
import { pluginIcon } from './icon'
import { pluginParamsId } from './PluginParamsNav'
import { loadPlugins, usePlugins, type PluginRow } from './registry'
import { KeptList, loadRemoval, RemovalSummary, RemovePluginDialog } from './RemovePluginDialog'
import { sourceLabel } from './source-label'
import { openWrap } from './wrap-state'

export { pluginIcon }

export function PluginCard({ row, onPreview }: { row: PluginRow; onPreview?: (p: InstallPreview) => void }) {
  const { webErrors } = usePlugins()
  const { openSettings } = useNav()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'off' | 'delete' | 'rollback'>()
  const [preview, setPreview] = useState<RemovalPreview>()
  const [kept, setKept] = useState<KeptItem[]>([])
  const m = row.manifest
  const Icon = pluginIcon(m.icon)
  const error = row.error || webErrors.get(m.id) || ''
  const entry = useMarketEntry(row)
  const upgrade = useUpgrade(row)
  const bulkError = useBulkError(m.id)
  const deprecated = deprecatedModulesNote(m)
  const outdated = outdatedPluginNote(m)
  const homepage =
    entry?.homepage || m.homepage || (row.source.kind === 'github' ? `https://github.com/${row.source.ref}` : '')
  // 重新安装：市场里的按插件 id 装市场当前版本；单个插件的仓库按装时的分支和子目录；本机目录重新链接；压缩包没有来源可重装
  const s = row.source
  const reinstallFrom = m.wrap
    ? undefined
    : s.kind === 'github'
      ? () => pluginApi.fromGithub(entry ? { repo: s.ref, id: m.id } : { repo: s.ref, ref: s.tag, path: s.path })
      : s.kind === 'dir'
        ? () => pluginApi.fromDir(s.ref)
        : undefined
  const reinstall = async () => {
    if (!reinstallFrom || !onPreview) return
    setBusy(true)
    try {
      onPreview(await reinstallFrom())
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const askOff = () => {
    setPreview(undefined)
    setAsking('off')
    void loadRemoval(m.id).then(setPreview)
  }
  const toggle = async (on: boolean) => {
    setBusy(true)
    try {
      const r = await pluginApi.update(m.id, { enabled: on })
      setKept(r.removed?.kept ?? [])
      await loadPlugins()
      if (r.error) toast.error(t('插件启动失败：{error}', { error: r.error }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // 退回上一版（升级后有问题时）：服务端换回旧包、重启插件，这里重读列表
  const rollback = async () => {
    setBusy(true)
    try {
      const r = await pluginApi.rollback(m.id)
      await loadPlugins()
      if (r.error) toast.error(t('插件启动失败：{error}', { error: r.error }))
      else toast.success(t('已退回 {name} {version}', { name: m.name, version: row.rollback }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card padding="md" className="flex flex-col gap-2" data-plugin-card={m.id}>
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
            row.enabled ? 'bg-accent-soft text-accent-text' : 'bg-sel text-subtle',
          )}
        >
          <Icon className="h-4.5 w-4.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-prose font-semibold">{m.name}</span>
            <Badge>v{m.version}</Badge>
            {m.wrap && (
              <Badge tone="accent" title={t('从 GitHub 链接包装的插件')}>
                <Package className="h-3 w-3" />
                {t('包装 · GitHub')}
              </Badge>
            )}
            {row.hasCode && <Badge tone="warning">{t('含代码')}</Badge>}
          </div>
          <p className="truncate text-xs text-subtle" title={sourceLabel(row.source, m.wrap)}>
            {sourceLabel(row.source, m.wrap)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-subtle" />}
          <Switch
            checked={row.enabled}
            disabled={busy}
            aria-label={row.enabled ? t('关掉插件 {name}', { name: m.name }) : t('打开插件 {name}', { name: m.name })}
            onCheckedChange={(on) => (on ? void toggle(true) : askOff())}
          />
        </div>
      </div>
      {m.description && <p className="line-clamp-2 text-body leading-relaxed text-muted">{t(m.description)}</p>}
      {m.source && (
        <a
          href={m.source.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 self-start text-xs text-subtle hover:text-fg"
        >
          {t('上游 {name} {version}（{license}）', m.source)}
          <ExternalLink className="h-3 w-3" />
        </a>
      )}
      <PluginContributions manifest={m} />
      {outdated && <p className="text-xs [overflow-wrap:anywhere] text-warning">{outdated}</p>}
      {deprecated && <p className="text-xs [overflow-wrap:anywhere] text-warning">{deprecated}</p>}
      {error && <p className="text-xs break-all text-danger">{error}</p>}
      {bulkError && <p className="text-xs break-all text-danger">{bulkError}</p>}
      {!!kept.length && (
        <div className="text-xs text-subtle">
          {t('关掉后保留了这些副本：')}
          <KeptList kept={kept} />
        </div>
      )}
      <div className="mt-auto flex items-center gap-1 pt-1">
        <UpgradeButton id={m.id} version={m.version} upgrade={upgrade} onPreview={onPreview} />
        {/* 参数和运行状态在设置 →「插件参数」里按插件分页配置，卡片上只留入口 */}
        {row.enabled && (
          <Button size="sm" variant="ghost" onClick={() => openSettings(pluginParamsId(m.id))}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {t('参数')}
          </Button>
        )}
        <Menu modal={false}>
          <MenuTrigger asChild>
            <IconButton
              icon={MoreHorizontal}
              label={t('插件 {name} 的更多操作', { name: m.name })}
              size="sm"
              className="ml-auto"
            />
          </MenuTrigger>
          <MenuContent>
            {row.rollback && (
              <MenuItem disabled={busy} onSelect={() => setAsking('rollback')}>
                <Undo2 className="h-3.5 w-3.5" />
                {t('退回上一版 v{version}', { version: row.rollback })}
              </MenuItem>
            )}
            {m.wrap && (
              <MenuItem disabled={busy} onSelect={() => openWrap({ url: m.wrap!.repo, update: true })}>
                <RotateCcw className="h-3.5 w-3.5" />
                {t('重新包装')}
              </MenuItem>
            )}
            {reinstallFrom && onPreview && (
              <MenuItem disabled={busy} onSelect={() => void reinstall()}>
                <RotateCcw className="h-3.5 w-3.5" />
                {s.kind === 'dir' ? t('重新链接') : t('重新安装')}
              </MenuItem>
            )}
            {homepage && (
              <MenuItem onSelect={() => window.open(homepage, '_blank', 'noreferrer')}>
                <ExternalLink className="h-3.5 w-3.5" />
                {t('打开主页')}
              </MenuItem>
            )}
            {(row.rollback || m.wrap || (reinstallFrom && onPreview) || homepage) && <MenuSeparator />}
            <MenuItem danger onSelect={() => setAsking('delete')}>
              <Trash2 className="h-3.5 w-3.5" />
              {t('删除插件')}
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <ConfirmDialog
        open={asking === 'off'}
        onOpenChange={(o) => !o && setAsking(undefined)}
        title={t('关掉插件「{name}」？', { name: m.name })}
        confirmText={t('关掉')}
        description={
          <div className="flex flex-col gap-2">
            <span>
              {t(
                '会停掉它的后台和工具，对话里不再挂它的工具，它带的钩子、测试步骤和「/」命令一起撤掉，它装的没改过的技能也一起删掉。',
              )}
            </span>
            <RemovalSummary preview={preview} />
          </div>
        }
        onConfirm={async () => {
          setAsking(undefined)
          await toggle(false)
        }}
      />
      <ConfirmDialog
        open={asking === 'rollback'}
        onOpenChange={(o) => !o && setAsking(undefined)}
        title={t('退回插件「{name}」的上一版？', { name: m.name })}
        confirmText={t('退回')}
        description={t(
          '会从 v{current} 换回升级前的 v{version} 并重新启动插件，参数和插件数据不动。之后想回到 v{current} 可以再点一次退回。',
          { current: m.version, version: row.rollback },
        )}
        onConfirm={async () => {
          setAsking(undefined)
          await rollback()
        }}
      />
      <RemovePluginDialog
        id={m.id}
        name={m.name}
        source={row.source}
        open={asking === 'delete'}
        onClose={() => setAsking(undefined)}
      />
    </Card>
  )
}
