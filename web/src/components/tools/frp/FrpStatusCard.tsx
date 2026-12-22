import { Copy, Download, FileDown, Play, RotateCw, Square } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { configError, rdpFile, rdpMapping } from '@shared/tools/frp/config'
import type { FrpOverview } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { copyText } from '@/lib/copy-text'
import { saveText } from '@/lib/save-file'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { IconButton } from '@/components/ui/icon-button'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import type { FrpPage } from './use-frp'

const STATE: Record<FrpOverview['frpc']['state'], { tone: StatusTone; label: () => string }> = {
  off: { tone: 'idle', label: () => t('没有运行') },
  starting: { tone: 'run', label: () => t('正在连接') },
  running: { tone: 'ok', label: () => t('运行中') },
  error: { tone: 'err', label: () => t('出错了') },
}

/** 第一张卡：现在通没通、别的电脑连哪个地址、启动 / 停止 */
export function FrpStatusCard({ page }: { page: FrpPage }) {
  const { data, draft, busy, run, patch } = page
  if (!data || !draft) return null
  const cfg = data.config
  const rdp = rdpMapping(cfg)
  const addr = cfg.host && rdp ? `${cfg.host}:${rdp.remotePort}` : ''
  const st = STATE[data.frpc.state]
  // 本机 frpc 的启停只看本机参数，不看服务器装没装（用户 2026-12-22：远端没装也能启动、停止）
  const blocker = configError(cfg)
  // 服务器上确实查到没装时提醒一句：frpc 会一直重连，直到服务器那边装好
  const frpsMissing = !!data.frps && !data.frps.error && !data.frps.installed
  const on = data.frpc.state === 'running' || data.frpc.state === 'starting'
  // 本机还没有 frpc 时按钮叫「部署客户端」：先下载、核对 frpc 再启动；服务器的「部署」不碰本机（用户 2026-12-11）
  const clientReady = !!data.packages.find((p) => p.name === 'frpc')?.ready

  return (
    <Card padding="lg" className="flex flex-col gap-4" data-frp-status>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-heading font-semibold">{t('远程桌面')}</h3>
        <StatusPill tone={st.tone} spin={data.frpc.state === 'starting'}>
          {st.label()}
        </StatusPill>
        <div className="ml-auto flex items-center gap-2">
          {on ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={!!busy}
                onClick={() => void run('restart', () => call(C.frpStart, { body: {} }).then(page.setData), false)}
              >
                <RotateCw className="h-3.5 w-3.5" />
                {t('重连')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!!busy}
                onClick={() => void run('stop', () => call(C.frpStop, { body: {} }).then(page.setData), false)}
              >
                <Square className="h-3.5 w-3.5" />
                {t('停止')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={!!blocker || !!busy}
              title={blocker || (clientReady ? undefined : t('下载本机的 frpc 并连上服务器'))}
              data-frp-client={clientReady ? 'ready' : 'missing'}
              onClick={() => void run('start', () => call(C.frpStart, { body: {} }).then(page.setData))}
            >
              {clientReady ? <Play className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
              {clientReady ? t('启动') : t('部署客户端')}
            </Button>
          )}
        </div>
      </div>

      {data.frpc.state === 'error' && data.frpc.error && (
        <p className="text-body whitespace-pre-line text-danger">{data.frpc.error}</p>
      )}
      {!on && blocker && <p className="text-body text-muted">{blocker}</p>}
      {!blocker && frpsMissing && (
        <p className="text-body text-warning" data-frp-frps-missing>
          {t('服务器上还没有 frps：本机 frpc 可以先启动，会一直重连，到右边「服务器 frps」里部署好就能连上')}
        </p>
      )}

      {addr && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">{t('别的电脑在「远程桌面连接」里填')}</span>
          <div className="flex min-w-0 items-center gap-2 rounded-lg bg-sel/40 px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono text-body" data-frp-address>
              {addr}
            </span>
            <IconButton
              icon={Copy}
              size="sm"
              label={t('复制地址')}
              onClick={() => void copyText(addr, { done: t('已复制'), fail: t('复制失败') })}
            />
            <IconButton
              icon={FileDown}
              size="sm"
              label={t('下载 .rdp 文件（双击就连）')}
              onClick={() =>
                saveText(`${cfg.host}-${rdp!.remotePort}.rdp`, rdpFile(cfg.host, rdp!.remotePort), 'application/x-rdp')
              }
            />
          </div>
          <span className="text-caption text-subtle">
            {t('用这台电脑的 Windows 账号和密码登录。面板退出后远程桌面也会断开。')}
          </span>
        </div>
      )}

      {/* 整行不用 label：label 里点行里任何空白都会切换开关，容易误点 */}
      <div className="flex items-center gap-3 border-t pt-4">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-body">{t('面板打开时自动连接')}</span>
          <span className="text-caption text-subtle">{t('不做开机自启：frpc 跟着面板走，面板退出就停')}</span>
        </span>
        <Switch
          checked={draft.autoConnect}
          aria-label={t('面板打开时自动连接')}
          onCheckedChange={(v) => patch((c) => ({ ...c, autoConnect: v }))}
        />
      </div>
    </Card>
  )
}
