import { useEffect, useState } from 'react'
import { KeyRound, Play, RefreshCw, RotateCw, Rocket, Square, UploadCloud, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpsAction, FrpsStatus } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { FoldBar } from '@/components/ui/fold-bar'
import { IconButton } from '@/components/ui/icon-button'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { FrpSteps } from './FrpSteps'
import { FrpSyncDiff } from './FrpSyncDiff'
import type { FrpPage } from './use-frp'

/** 自动查 frps 的结果多久内算新的：页面切走再回来不重复登录服务器 */
const FRESH_MS = 5 * 60_000

function pill(s: FrpsStatus | null, hasHost: boolean): { tone: StatusTone; label: string } {
  if (!s) return { tone: 'idle', label: hasHost ? t('还没查') : t('没填服务器') }
  if (s.error) return { tone: 'err', label: t('查不到') }
  if (!s.installed) return { tone: 'idle', label: t('没部署') }
  if (s.active === 'active') return { tone: 'ok', label: t('运行中') }
  if (s.active === 'activating') return { tone: 'run', label: t('正在启动') }
  if (s.active === 'failed') return { tone: 'err', label: t('启动失败') }
  return { tone: 'wait', label: t('已停止') }
}

/** systemd 的时间「Fri 2026-12-11 09:12:40 CST」只留「12-11 09:12」，完整的放悬停提示 */
const shortTime = (s: string) => /\d{4}-(\d{2}-\d{2}) (\d{2}:\d{2})/.exec(s)?.slice(1).join(' ') ?? s

/** 服务器上和本机对不上的参数（FrpsStatus.stale 的键）的显示名 */
const staleLabel = (k: string) =>
  ({ bindPort: t('frpc 连接端口'), ports: t('可映射的端口段'), token: t('连接令牌'), tls: t('强制 TLS') })[k] ?? k

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

/**
 * 服务器上的 frps：现在的状态（版本、运行、连接端口、开机自启、内存、日志）和对它的操作
 * （刷新、重启、停止 / 启动、部署 / 更新、同步参数）。用户 2026-12-11 要求：已经部署的显示「重新部署」，
 * 能看 frps 状态、刷新、重启、更新。状态每次都登录服务器现查，打开页面时能免密登录就自动查一次
 */
export function FrpsCard({ page }: { page: FrpPage }) {
  const { data, draft, busy, run, canSsh, needPw } = page
  const [preview, setPreview] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const s = data?.frps ?? null
  // 查完重取整份状态：查到已装会改部署记录（按钮跟着变成「重新部署」）；有推送时推送也会到
  const reload = async <T,>(r: T) => {
    page.setData(await call(C.frp))
    return r
  }
  const host = data?.config.host ?? ''
  const deployedVer = data?.config.deployed.version ?? ''

  // 打开页面时：填了服务器、不用输密码就能登录、最近没查过，就自动查一次（只查不改）。
  // 不看面板有没有记下部署过：服务器可能是别处装的、或者记录被清过，以前因此一直显示「部署到服务器」（用户 2026-12-22）
  useEffect(() => {
    if (!host || needPw || data?.job?.running) return
    if (s && Date.now() - s.checkedAt < FRESH_MS) return
    void call(C.frpsStatus, { body: {} })
      .then(reload)
      .catch(() => {})
    // 只在换了服务器、登录方式变了时考虑；查的结果经推送回到 data.frps
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [host, needPw])

  if (!data || !draft) return null
  const job = data.job
  const running = !!job?.running
  const installed = s ? s.installed : !!deployedVer
  const outdated = installed && !!(s?.version || deployedVer) && (s?.version || deployedVer) !== data.version
  const p = pill(s, !!host)
  const showDeploy = !!host && (s ? !s.error : !!deployedVer)
  const active = s?.active === 'active'

  const refresh = () => run('frps', (pw) => call(C.frpsStatus, { body: pw }).then(reload), false)
  const act = (action: FrpsAction) =>
    run(`frps-${action}`, (pw) => call(C.frpsAction, { body: { ...pw, action } }).then(reload), false).then((r) => {
      if (r)
        toast.success(action === 'restart' ? t('frps 已重启') : action === 'stop' ? t('frps 已停止') : t('frps 已启动'))
    })
  const adoptToken = () =>
    run('frps-token', (pw) => call(C.frpsAdoptToken, { body: pw }).then(reload), false).then((r) => {
      if (r) toast.success(t('本机已改用服务器上的令牌'))
    })
  const deploy = () =>
    run('deploy', (pw) => call(C.frpDeploy, { body: pw }).then(page.setData)).then(() => setPreview(false))

  return (
    <Card padding="lg" className="flex flex-col gap-4" data-frp-frps>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-heading font-semibold">{t('服务器 frps')}</h3>
        <span data-frps-state={p.label}>
          <StatusPill tone={p.tone} spin={s?.active === 'activating' || busy === 'frps'}>
            {p.label}
          </StatusPill>
        </span>
        <span className="text-caption text-subtle">
          {s?.checkedAt
            ? t('{time} 查的', { time: new Date(s.checkedAt).toLocaleTimeString() })
            : t('登录服务器现查，不轮询')}
        </span>
        <IconButton
          icon={RefreshCw}
          size="sm"
          className="ml-auto"
          label={t('刷新 frps 状态')}
          disabled={!canSsh || !draft.host}
          onClick={() => void refresh()}
        />
      </div>

      {s?.error && <p className="text-body whitespace-pre-line text-danger">{s.error}</p>}

      {installed && s && !s.error && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3" data-frps-facts>
          <Fact label={t('版本')}>
            <span className={outdated ? 'text-warning' : ''}>{s.version}</span>
            {outdated && <span className="text-caption text-subtle"> → {data.version}</span>}
          </Fact>
          <Fact label={t('连接端口 {port}', { port: String(data.config.bindPort) })}>
            <span className={s.listening ? 'text-success' : 'text-danger'}>
              {s.listening ? t('在监听') : t('没在监听')}
            </span>
          </Fact>
          <Fact label={t('开机自启')}>{s.enabled ? t('已开') : t('没开')}</Fact>
          <Fact label={t('启动于')}>
            <span title={s.since}>{s.since ? shortTime(s.since) : '—'}</span>
          </Fact>
          <Fact label={t('内存')}>{s.memory ? mb(s.memory) : '—'}</Fact>
          <Fact label={t('系统')}>
            <span title={`${s.os} ${s.arch}`}>{[s.os, s.arch].filter(Boolean).join(' · ') || '—'}</span>
          </Fact>
        </dl>
      )}
      {s && s.installed && s.stale.length > 0 && (
        <div className="flex flex-col gap-2" data-frps-stale>
          <p className="text-body text-warning">
            {t(
              '服务器上的参数和本机不一样（{items}）：点「同步参数」把本机的写到服务器，不然本机 frpc 连不上或映射不生效',
              {
                items: s.stale.map(staleLabel).join('、'),
              },
            )}
          </p>
          {s.stale.includes('token') && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => void adoptToken()}>
                <KeyRound className="h-3.5 w-3.5" />
                {t('改用服务器上的令牌')}
              </Button>
              <span className="text-caption text-subtle">
                {t(
                  '令牌是本机生成、部署或同步时写到服务器的；本机的换过（换了数据目录、点过「换一个」）时，用服务器上的就不用动服务器',
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {s && !s.error && !s.installed && (
        <p className="text-body text-muted">
          {t(
            '服务器上还没有面板装的 frps：点「部署到服务器」装上（只装服务器，本机 frpc 在「远程桌面」卡片里单独启动）',
          )}
        </p>
      )}
      {!host && <p className="text-body text-muted">{t('先在「云服务器」里填好服务器地址')}</p>}
      {host && !s && !needPw && <p className="text-body text-muted">{t('正在登录服务器查 frps…')}</p>}
      {host && !s && needPw && <p className="text-body text-muted">{t('输入服务器密码后点刷新，查看 frps 的状态')}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {installed && s && !s.error && (
          <>
            <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => void act('restart')}>
              <RotateCw className="h-3.5 w-3.5" />
              {t('重启')}
            </Button>
            {active ? (
              <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => setConfirmStop(true)}>
                <Square className="h-3.5 w-3.5" />
                {t('停止')}
              </Button>
            ) : (
              <Button variant="secondary" size="sm" disabled={!canSsh} onClick={() => void act('start')}>
                <Play className="h-3.5 w-3.5" />
                {t('启动')}
              </Button>
            )}
          </>
        )}
        {/* 部署 / 同步只在知道服务器上装没装时给：没查过（也没部署记录）、查不到时按钮会误导成「还没部署」
            （用户 2026-12-22：已经装了的服务器还显示部署按钮） */}
        {showDeploy && (
          <div className="ml-auto flex items-center gap-2">
            {installed && (
              <Button
                variant={s?.stale.length ? 'primary' : 'secondary'}
                size="sm"
                disabled={!canSsh}
                onClick={() => setPreview(true)}
              >
                <UploadCloud className="h-3.5 w-3.5" />
                {t('同步参数')}
              </Button>
            )}
            <Button
              size="sm"
              variant={installed && !outdated ? 'secondary' : 'primary'}
              disabled={!canSsh}
              onClick={() => void deploy()}
              data-frp-deploy
            >
              <Rocket className="h-3.5 w-3.5" />
              {!installed
                ? t('部署到服务器')
                : outdated
                  ? t('更新到 {version}', { version: data.version })
                  : t('重新部署')}
            </Button>
          </div>
        )}
      </div>

      {preview && !running && <FrpSyncDiff page={page} onClose={() => setPreview(false)} />}

      {job && (
        <div className="flex flex-col gap-3 rounded-lg bg-sel/30 p-4" data-frp-job={job.kind}>
          <div className="flex items-center gap-2">
            <span className="text-body font-medium">
              {job.kind === 'deploy' ? t('部署') : job.kind === 'sync' ? t('同步参数') : t('下载程序包')}
            </span>
            {!job.running && (
              <span className={job.error ? 'text-caption text-danger' : 'text-caption text-success'}>
                {job.error ? t('没有完成') : t('完成')}
              </span>
            )}
            {!job.running && (
              <Button
                size="icon-sm"
                variant="ghost"
                className="ml-auto"
                aria-label={t('收起')}
                title={t('收起')}
                onClick={() =>
                  void call(C.frpClearJob, { body: {} })
                    .then(page.setData)
                    .catch((e) => toast.error((e as Error).message))
                }
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <FrpSteps steps={job.steps} />
          {job.error && <p className="text-body whitespace-pre-line text-danger">{job.error}</p>}
        </div>
      )}

      {s && s.log.length > 0 && (
        <div className="flex flex-col gap-2">
          <FoldBar open={logOpen} onToggle={() => setLogOpen((v) => !v)}>
            {t('frps 日志（最近 {n} 行）', { n: String(s.log.length) })}
          </FoldBar>
          {logOpen && (
            <pre
              className="max-h-72 overflow-auto rounded-lg bg-sel/30 p-3 font-mono text-caption whitespace-pre-wrap"
              data-frps-log
            >
              {s.log.join('\n')}
            </pre>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={t('停止服务器上的 frps？')}
        description={t('停了以后别的电脑连不进来，本机 frpc 也会一直重连，直到再点「启动」。')}
        confirmText={t('停止')}
        onConfirm={() => act('stop').then(() => setConfirmStop(false))}
      />
    </Card>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-subtle">{label}</dt>
      <dd className="min-w-0 truncate text-body">{children}</dd>
    </div>
  )
}
