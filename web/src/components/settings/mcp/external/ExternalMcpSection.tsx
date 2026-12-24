import { useEffect, useState } from 'react'
import { Copy, Link2, Network, Terminal } from 'lucide-react'
import type { ExternalMcpView } from '@shared/mcp-library/external'
import type { ManualInstall } from '@shared/mcp-library/manual'
import { t } from '@shared/i18n'
import { mcpExternalContract as X } from '@shared/api-contract/mcp-external'
import { call } from '@/lib/api/call'
import { cliColor } from '@/lib/cli-style'
import { useOpenMounts } from '@/lib/mounts/open'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { StatusPill } from '@/components/ui/status-pill'
import { ManualInstallDialog } from './ManualInstallDialog'

type Client = ExternalMcpView['clients'][number]

const ago = (ms?: number) => {
  if (!ms) return t('还没用过')
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 1) return t('刚刚用过')
  if (min < 60) return t('{n} 分钟前用过', { n: min })
  const hr = Math.round(min / 60)
  return hr < 48 ? t('{n} 小时前用过', { n: hr }) : t('{n} 天前用过', { n: Math.round(hr / 24) })
}

/**
 * 「在面板外使用」（ADR 0098、0113，用户 2026-12-06「MCP 页提供手动安装」）：插件的 MCP 给面板外的 Agent 用。
 * 能挂载的 Agent 在「挂载到 Agent」里勾，这里只说明现在挂没挂、给一个跳过去的按钮；挂载不了的照旧一键接入；
 * 别的 Agent 用手动安装。下面是已有的接入方（复制配置、撤销）。
 * 设置 →「MCP」的插件页和插件自己的设置页共用这一个组件（插件经开放模块用）。
 * 来源没登记（插件没开、旧版插件）时整节不显示。
 */
export function ExternalMcpSection({ source }: { source: string }) {
  const [d, setD] = useState<ExternalMcpView | null>()
  const [busy, setBusy] = useState('')
  const [revoking, setRevoking] = useState<Client>()
  const [manual, setManual] = useState<{ cli?: string; list?: ManualInstall[] }>()
  const openMounts = useOpenMounts()
  useEffect(() => {
    let live = true
    call(X.view, { params: { source } })
      .then((v) => live && setD(v))
      .catch(() => live && setD(null))
    return () => {
      live = false
    }
  }, [source])
  if (!d) return null
  const run = async (id: string, f: () => Promise<ExternalMcpView>, done?: string) => {
    setBusy(id)
    try {
      setD(await f())
      if (done) toast.success(done)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const byId = new Map(d.clients.map((c) => [c.id, c]))
  const mountable = d.clis.filter((c) => c.mountable)
  const rest = d.clis.filter((c) => !c.mountable)
  return (
    <div className="flex flex-col gap-3 rounded-lg border px-4 py-3.5" data-external-mcp={source}>
      <div className="flex items-center gap-2">
        <Network className="h-4 w-4 shrink-0 text-muted" />
        <span className="text-body font-medium">{t('在面板外使用')}</span>
        <span className="font-mono text-footnote text-subtle">{d.name}</span>
        <span className="flex-1" />
        <Button size="sm" variant="secondary" onClick={() => setManual({})}>
          <Terminal className="h-3.5 w-3.5" />
          {t('手动安装')}
        </Button>
      </div>
      <p className="text-footnote leading-relaxed text-muted">
        {t(
          '不经面板直接打开的 Agent 也能用这个插件的工具，面板没开时也行。{names} 在「挂载到 Agent」里勾上就有；别的 Agent 用「手动安装」拿到命令和配置，自己执行或粘贴。每个接入方有自己的凭据，可以随时撤销。',
          { names: mountable.map((c) => c.name).join(t('、')) },
        )}
      </p>
      {mountable.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-2.5">
          {mountable.map((cli) => (
            <span
              key={cli.id}
              className="flex items-center gap-2"
              data-external-mount={`${cli.id}:${cli.mounted ? 'on' : 'off'}`}
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(cli.id) }} />
              <span className="text-body">{cli.name}</span>
              {cli.mounted ? (
                <StatusPill tone="ok">{t('已挂载')}</StatusPill>
              ) : cli.state === 'ours' ? (
                <StatusPill tone="wait">{t('旧的接入')}</StatusPill>
              ) : (
                <StatusPill tone="idle">{t('没挂载')}</StatusPill>
              )}
            </span>
          ))}
          <span className="flex-1" />
          {d.item ? (
            <Button size="sm" onClick={() => openMounts(d.item)}>
              <Link2 className="h-3.5 w-3.5" />
              {t('去挂载')}
            </Button>
          ) : (
            <span className="text-footnote text-subtle">{t('插件升级到新版后能挂载，现在先用「手动安装」')}</span>
          )}
        </div>
      )}
      {mountable.some((c) => !c.mounted && c.state === 'ours') && (
        <p className="text-footnote text-subtle">{t('以前一键接入的还能用；挂载时换成新的，旧凭据跟着作废。')}</p>
      )}
      {rest.map((cli) => {
        const owner = cli.client ? byId.get(cli.client) : undefined
        return (
          <div
            key={cli.id}
            className="flex items-center gap-2 border-t pt-2.5"
            data-external-cli={`${cli.id}:${cli.state}`}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-body">{cli.name}</span>
                {cli.state === 'ours' ? (
                  <StatusPill tone="ok">{t('已接入')}</StatusPill>
                ) : cli.state === 'other' ? (
                  <StatusPill tone="wait">{t('有同名条目，凭据可能已失效')}</StatusPill>
                ) : (
                  <StatusPill tone="idle">{t('没接入')}</StatusPill>
                )}
              </div>
              <code className="truncate font-mono text-footnote text-subtle" title={cli.file}>
                {cli.file}
              </code>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setManual({ cli: cli.id })}>
              {t('手动安装')}
            </Button>
            {owner ? (
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setRevoking(owner)}>
                {t('撤销')}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run(
                    cli.id,
                    () => call(X.install, { params: { source }, body: { cli: cli.id } }),
                    t('已接入 {cli}：新开的 {cli} 会话里就有这些工具', { cli: cli.name }),
                  )
                }
              >
                {cli.state === 'other' ? t('重新接入') : t('一键接入')}
              </Button>
            )}
          </div>
        )
      })}
      {d.clients.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t pt-2.5">
          <span className="text-footnote font-medium text-muted">{t('接入方')}</span>
          {d.clients.map((c) => (
            <div key={c.id} className="flex items-center gap-2" data-external-client={c.id}>
              <span className="min-w-0 truncate text-body">{c.name}</span>
              {c.mount && (
                <Badge title={t('挂载时发的凭据：在「挂载到 Agent」里取消勾选或卸下，它跟着作废')}>{t('挂载')}</Badge>
              )}
              {c.running ? (
                <StatusPill tone="wait" spin>
                  {t('正在跑 {n} 个', { n: c.running })}
                </StatusPill>
              ) : c.online ? (
                <StatusPill tone="ok">{t('连着')}</StatusPill>
              ) : null}
              <span className="text-footnote text-subtle">{ago(c.lastUsedAt)}</span>
              <span className="flex-1" />
              {!c.mount && (
                <>
                  <IconButton
                    icon={Copy}
                    size="xs"
                    label={t('再拿一次安装命令和配置')}
                    onClick={() =>
                      void call(X.clientManual, { params: { source, id: c.id } })
                        .then((r) => setManual({ cli: c.clis[0], list: r.manual }))
                        .catch((e: Error) => toast.error(e.message))
                    }
                  />
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setRevoking(c)}>
                    {t('撤销')}
                  </Button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {manual && (
        <ManualInstallDialog
          open
          onOpenChange={(o) => !o && setManual(undefined)}
          manual={manual.list}
          initialCli={manual.cli}
          defaultName={
            manual.cli ? t('{cli} · 手动', { cli: d.clis.find((x) => x.id === manual.cli)?.name ?? '' }) : undefined
          }
          onIssue={async (name) => {
            try {
              const r = await call(X.manual, { params: { source }, body: { name } })
              setD(r.view)
              setManual((m) => ({ ...m, list: r.manual }))
            } catch (e) {
              toast.error((e as Error).message)
            }
          }}
        />
      )}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(undefined)}
        title={t('撤销「{name}」的接入？', { name: revoking?.name ?? '' })}
        confirmText={t('撤销')}
        description={t('凭据马上失效，一键接入写进 Agent 配置的那一项也会删掉；它正在跑的任务会被取消。')}
        onConfirm={async () => {
          const c = revoking
          setRevoking(undefined)
          if (c)
            await run(
              c.id,
              () => call(X.revoke, { params: { source, id: c.id }, body: {} }),
              t('已撤销「{name}」', { name: c.name }),
            )
        }}
      />
    </div>
  )
}
