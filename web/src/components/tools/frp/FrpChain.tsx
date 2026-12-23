import { useState } from 'react'
import {
  Copy,
  Download,
  FileDown,
  Laptop,
  Monitor,
  MonitorSmartphone,
  Play,
  RefreshCw,
  RotateCw,
  Rocket,
  Server,
  Square,
  UploadCloud,
} from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { configError, rdpFile, rdpMapping } from '@shared/tools/frp/config'
import { call } from '@/lib/api/call'
import { copyText } from '@/lib/copy-text'
import { saveText } from '@/lib/save-file'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { ChainLink, ChainNode, LinkChain } from '@/components/ui/link-chain'
import { Progress } from '@/components/ui/progress'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { frpcPill, frpsPill, rdpPill, shortTime } from './frps-view'
import type { FrpChecks } from './use-frp-checks'
import type { FrpPage } from './use-frp'
import type { Frps } from './use-frps'

/**
 * 页面最上面整宽的一条：别的电脑 → 云服务器 → 这台电脑 → 远程桌面。连的就是这四段，断在哪一段、
 * 该点哪个按钮都在那一段上，不用在几张卡片之间找
 */
export function FrpChain({ page, frps, checks }: { page: FrpPage; frps: Frps; checks: FrpChecks }) {
  const { data } = page
  if (!data) return null
  const cfg = data.config
  const rdp = rdpMapping(cfg)
  const st = rdp && data.mappingStates[rdp.id]
  const run = data.frpc.state
  const frpc: StatusTone = frpcPill(run).tone
  // 公网那一段：frpc 连上了、这条映射也开成了才算通；frpc 没连上时服务器上根本没开这个端口
  const outside: StatusTone = run === 'running' ? (st && !st.ok ? 'err' : 'ok') : 'idle'
  // 本机这一段：只有建议（黄）也是连得上的，查出没过的才算断
  const desk = rdpPill(checks.rdp).tone
  const local: StatusTone = desk === 'wait' ? 'ok' : desk
  return (
    <LinkChain className="shrink-0 border-b px-4 py-4 md:px-5">
      <PeerNode page={page} tone={outside} />
      <ChainLink
        tone={outside}
        label={rdp ? String(rdp.remotePort) : undefined}
        title={
          outside === 'ok'
            ? t('公网端口已打开')
            : outside === 'err'
              ? t('公网端口没打开')
              : t('还没通：本机 frpc 连上服务器后才打开公网端口')
        }
      />
      <ServerNode page={page} frps={frps} />
      <ChainLink
        tone={frpc}
        label={String(cfg.bindPort)}
        title={t('本机 frpc 到云服务器：{state}', { state: frpcPill(run).label })}
      />
      <ClientNode page={page} />
      <ChainLink
        tone={local}
        label={rdp ? String(rdp.localPort) : undefined}
        title={t('frpc 到本机远程桌面：{state}', { state: rdpPill(checks.rdp).label })}
      />
      <DesktopNode page={page} checks={checks} />
    </LinkChain>
  )
}

/** 别的电脑：在「远程桌面连接」里填哪个地址 */
function PeerNode({ page, tone }: { page: FrpPage; tone: StatusTone }) {
  const cfg = page.data!.config
  const rdp = rdpMapping(cfg)
  const addr = cfg.host && rdp ? `${cfg.host}:${rdp.remotePort}` : ''
  return (
    <ChainNode
      icon={MonitorSmartphone}
      tone={tone}
      title={t('别的电脑')}
      main={addr && <span data-frp-address>{addr}</span>}
      tools={
        addr && (
          <>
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
          </>
        )
      }
      data-frp-peer=""
    >
      {addr
        ? t('在「远程桌面连接」里填这个地址，用这台电脑的 Windows 账号和密码登录')
        : cfg.host
          ? t('还没有映射远程桌面：在下面「端口映射」里加一条，本机端口 3389')
          : t('填好云服务器后，这里给出要连的地址')}
    </ChainNode>
  )
}

/** 云服务器上的 frps：查、启停、部署、同步 */
function ServerNode({ page, frps }: { page: FrpPage; frps: Frps }) {
  const { data, draft, busy, canSsh, needPw } = page
  const { s, host, installed, outdated, active, known } = frps
  const [confirmStop, setConfirmStop] = useState(false)
  const p = frpsPill(s, !!host)
  const version = data!.version
  return (
    <ChainNode
      icon={Server}
      tone={p.tone}
      title={t('云服务器')}
      // 这一段按钮最多，比别的端点宽一点
      className="@6xl:flex-[1.6]"
      pill={
        <span data-frps-state={p.label} className="flex">
          <StatusPill tone={p.tone} spin={s?.active === 'activating' || busy === 'frps'}>
            {p.label}
          </StatusPill>
        </span>
      }
      tools={
        <IconButton
          icon={RefreshCw}
          size="sm"
          label={t('刷新 frps 状态')}
          disabled={!canSsh || !draft?.host}
          onClick={() => void frps.refresh()}
        />
      }
      main={host}
      actions={
        frps.showDeploy && (
          <>
            <Button
              size="sm"
              variant={installed && !outdated ? 'secondary' : 'primary'}
              disabled={!canSsh}
              onClick={() => void frps.deploy()}
              data-frp-deploy
            >
              <Rocket className="h-3.5 w-3.5" />
              {!installed ? t('部署到服务器') : outdated ? t('更新到 {version}', { version }) : t('重新部署')}
            </Button>
            {installed && (
              <Button
                variant={s?.stale.length ? 'primary' : 'secondary'}
                size="sm"
                disabled={!canSsh}
                onClick={() => frps.setPreview(true)}
              >
                <UploadCloud className="h-3.5 w-3.5" />
                {t('同步参数')}
              </Button>
            )}
            {known && (
              <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => void frps.act('restart')}>
                <RotateCw className="h-3.5 w-3.5" />
                {t('重启')}
              </Button>
            )}
            {known &&
              (active ? (
                <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => setConfirmStop(true)}>
                  <Square className="h-3.5 w-3.5" />
                  {t('停止')}
                </Button>
              ) : (
                <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => void frps.act('start')}>
                  <Play className="h-3.5 w-3.5" />
                  {t('启动')}
                </Button>
              ))}
          </>
        )
      }
      data-frp-frps=""
    >
      {!host
        ? t('先在「云服务器」里填好服务器地址')
        : !s
          ? needPw
            ? t('输入服务器密码后点刷新，查看 frps 的状态')
            : t('正在登录服务器查 frps…')
          : s.error
            ? t('没查到 frps 的状态，原因写在下面')
            : !s.installed
              ? t('还没装 frps：点「部署到服务器」装上，只装服务器这一头')
              : [
                  `frps ${s.version}`,
                  s.listening
                    ? t('在监听 {port}', { port: String(data!.config.bindPort) })
                    : t('没在监听 {port}', { port: String(data!.config.bindPort) }),
                  active && s.since && t('{time} 启动', { time: shortTime(s.since) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={t('停止服务器上的 frps？')}
        description={t('停了以后别的电脑连不进来，本机 frpc 也会一直重连，直到再点「启动」。')}
        confirmText={t('停止')}
        onConfirm={() => frps.act('stop').then(() => setConfirmStop(false))}
      />
    </ChainNode>
  )
}

/** 这台电脑上的 frpc：启动、停止、重连。只看本机参数，不看服务器装没装（用户 2026-12-22：远端没装也能启动、停止） */
function ClientNode({ page }: { page: FrpPage }) {
  const { busy, run } = page
  const data = page.data!
  const st = frpcPill(data.frpc.state)
  const blocker = configError(data.config)
  const on = data.frpc.state === 'running' || data.frpc.state === 'starting'
  // 本机还没有 frpc 时按钮叫「部署客户端」：先下载、核对 frpc 再启动；服务器的「部署」不碰本机（用户 2026-12-11）
  const ready = !!data.packages.find((p) => p.name === 'frpc')?.ready
  const percent = data.frpc.percent
  return (
    <ChainNode
      icon={Laptop}
      tone={st.tone}
      title={t('这台电脑')}
      pill={
        <StatusPill tone={st.tone} spin={data.frpc.state === 'starting'}>
          {percent === undefined ? st.label : percent < 0 ? t('正在下载') : t('正在下载 {n}%', { n: String(percent) })}
        </StatusPill>
      }
      main={`frpc ${data.version}`}
      actions={
        on ? (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={!!busy}
              onClick={() => void run('stop', () => call(C.frpStop, { body: {} }).then(page.setData), false)}
            >
              <Square className="h-3.5 w-3.5" />
              {t('停止')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!!busy}
              onClick={() => void run('restart', () => call(C.frpStart, { body: {} }).then(page.setData), false)}
            >
              <RotateCw className="h-3.5 w-3.5" />
              {t('重连')}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            disabled={!!blocker || !!busy}
            title={blocker || (ready ? undefined : t('下载本机的 frpc 并连上服务器'))}
            data-frp-client={ready ? 'ready' : 'missing'}
            onClick={() => void run('start', () => call(C.frpStart, { body: {} }).then(page.setData))}
          >
            {ready ? <Play className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
            {ready ? t('启动') : t('部署客户端')}
          </Button>
        )
      }
      data-frp-status=""
    >
      {percent !== undefined ? (
        <>
          {t('第一次启动要先下载 frpc，下好会自动连上')}
          <Progress
            className="mt-2"
            value={Math.max(0, percent)}
            indeterminate={percent < 0}
            tone="run"
            size="xs"
            label={t('下载 frpc')}
          />
        </>
      ) : !on && blocker ? (
        blocker
      ) : on ? (
        t('面板退出后 frpc 也停，远程桌面会断开')
      ) : ready ? (
        t('点「启动」连上云服务器')
      ) : (
        t('还没有 frpc：第一次启动会先下载')
      )}
    </ChainNode>
  )
}

/** 本机的远程桌面服务：开没开、在不在听 */
function DesktopNode({ page, checks }: { page: FrpPage; checks: FrpChecks }) {
  const data = page.data!
  const rdp = rdpMapping(data.config)
  const p = rdpPill(checks.rdp)
  const first =
    checks.rdp?.items.find((x) => x.ok === false && !x.warn) ?? checks.rdp?.items.find((x) => x.ok === false)
  return (
    <ChainNode
      icon={Monitor}
      tone={p.tone}
      title={t('远程桌面')}
      pill={data.windows && <StatusPill tone={p.tone}>{p.label}</StatusPill>}
      main={rdp && `${rdp.localIP}:${rdp.localPort}`}
      actions={
        data.windows && (
          <Button variant="secondary" size="sm" disabled={!!page.busy} onClick={() => void checks.runRdp()}>
            {t('检查本机远程桌面')}
          </Button>
        )
      }
      data-frp-desktop=""
    >
      {!data.windows
        ? t('这台电脑不是 Windows：远程桌面检查只在 Windows 上能做，映射别的端口照常可用')
        : first
          ? first.title
          : checks.rdp
            ? t('这台电脑的远程桌面开着，账号要有密码')
            : t('看这台电脑的远程桌面开没开、端口对不对')}
    </ChainNode>
  )
}
