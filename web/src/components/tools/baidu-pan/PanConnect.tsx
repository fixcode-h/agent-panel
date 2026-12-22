import type { ReactNode } from 'react'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderLock,
  HardDrive,
  KeyRound,
  MonitorCheck,
  RotateCw,
  Save,
} from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { BDPAN_HOME, BDPAN_MIN_VERSION } from '@shared/tools/baidu-pan/cli'
import { call } from '@/lib/api/call'
import { copyText } from '@/lib/copy-text'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/status-pill'
import { PanStack } from './PanEmpty'
import { PanFileSkeleton } from './PanFileViews'
import type { PanPage } from './use-baidu-pan'

type StepState = 'done' | 'now' | 'later'

/**
 * 还没连上网盘时的文件区：背后是淡淡的文件列表，中间一块「连接你的百度网盘」。
 * 先装百度官方命令行，再授权自己的网盘；两步都要用户点了才做，一次只露出当前这一步
 */
export function PanConnect({ page }: { page: PanPage }) {
  const { data } = page
  if (!data) return null
  const { cli } = data
  const installed = cli.installed && !cli.tooOld
  return (
    <div className="relative flex min-h-0 flex-1 flex-col md:overflow-y-auto" data-pan-setup>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden opacity-60 [mask-image:linear-gradient(to_bottom,#000,transparent)]"
      >
        <PanFileSkeleton view="list" still />
      </div>
      <div className="relative m-auto flex w-full max-w-xl flex-col items-center gap-6 px-4 py-10">
        <div className="flex w-full flex-col items-center gap-6 rounded-3xl border bg-card px-6 py-8 @2xl:px-10">
          <PanStack />
          <div className="flex flex-col items-center gap-1.5 text-center">
            <h3 className="text-title font-semibold">{t('连接你的百度网盘')}</h3>
            <p className="max-w-md text-body text-muted">
              {t('用百度官方的命令行工具和你自己的账号下载，不经过任何第三方解析站。')}
            </p>
          </div>
          <ol className="flex w-full max-w-sm items-center gap-3">
            <Step n={1} state={installed ? 'done' : 'now'} label={t('安装官方工具')} />
            <span aria-hidden className={cn('h-px flex-1', installed ? 'bg-success' : 'bg-line-strong')} />
            <Step n={2} state={installed ? 'now' : 'later'} label={t('授权账号')} />
          </ol>
          <div className="flex w-full flex-col items-center gap-4">
            {installed ? <AuthStep page={page} /> : <InstallStep page={page} />}
          </div>
        </div>
      </div>
    </div>
  )
}

function Step({ n, state, label }: { n: number; state: StepState; label: string }) {
  return (
    <li className="flex items-center gap-2" data-pan-step={`${n}-${state}`}>
      <span
        className={cn(
          'grid h-6 w-6 shrink-0 place-items-center rounded-full text-caption font-medium',
          state === 'done' && 'bg-success/12 text-success',
          state === 'now' && 'bg-accent text-on-accent',
          state === 'later' && 'bg-sel text-subtle',
        )}
      >
        {state === 'done' ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <span className={cn('text-body', state === 'now' ? 'font-medium' : 'text-subtle')}>{label}</span>
    </li>
  )
}

const Note = ({ children, tone }: { children: ReactNode; tone?: 'warning' | 'danger' }) => (
  <p
    className={cn(
      'max-w-md text-center text-body break-words',
      tone === 'warning' ? 'text-warning' : tone === 'danger' ? 'text-danger' : 'text-muted',
    )}
  >
    {children}
  </p>
)

function InstallStep({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const { cli } = data
  if (!cli.supported && !cli.installed)
    return <Note tone="warning">{t('百度还没有出这个系统的 bdpan，这个小工具暂时用不了。')}</Note>
  if (cli.installing)
    return (
      <div className="flex w-full max-w-sm flex-col gap-2">
        <Progress
          label={t('安装进度')}
          value={cli.installing.percent}
          indeterminate={cli.installing.percent < 0}
          tone="run"
        />
        <span className="text-center text-caption text-muted tabular-nums">
          {cli.installing.step}
          {cli.installing.percent >= 0 && ` ${cli.installing.percent}%`}
        </span>
      </div>
    )
  return (
    <>
      <Note>
        {cli.tooOld
          ? t('现在装的是 {version}，需要 {min} 以上，重新装一次就行。', {
              version: cli.version,
              min: BDPAN_MIN_VERSION,
            })
          : t('面板会从百度的服务器下载 bdpan 的安装器（约 15 MB），和官方公布的校验值对上了才运行。')}{' '}
        <a href={BDPAN_HOME} target="_blank" rel="noreferrer" className="text-accent-text hover:underline">
          {t('看看它是什么')}
        </a>
      </Note>
      {cli.error && <Note tone="danger">{cli.error}</Note>}
      <Button disabled={!!busy} onClick={() => void run('install', () => call(C.panInstall, { body: {} }))}>
        <Download className="h-4 w-4" />
        {cli.tooOld ? t('更新 bdpan') : t('下载并安装')}
      </Button>
    </>
  )
}

function AuthStep({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const { account, cli } = data
  if (account.state === 'pending') return <PendingStep page={page} />
  if (account.state === 'error')
    return (
      <>
        <Note tone="warning">{t('查不到登录状态：{error}', { error: account.message || t('没有返回原因') })}</Note>
        <Button
          variant="secondary"
          disabled={!!busy}
          onClick={() => void run('refresh', () => call(C.panRefresh, { body: {} }))}
        >
          <RotateCw className="h-4 w-4" />
          {t('再查一次')}
        </Button>
      </>
    )
  // 官方要求授权前让用户看过这几条，点了按钮才算确认
  const notes = [
    { icon: MonitorCheck, text: t('只在自己的电脑上授权；公用电脑用完要点「退出登录」') },
    { icon: FolderLock, text: t('bdpan 只操作网盘里「我的应用数据/bdpan」这个文件夹，别的文件它不动') },
    { icon: HardDrive, text: t('凭据由 bdpan 加密存在这台电脑上，面板不读取也不上传') },
    { icon: Save, text: t('重要的资料请另外留一份备份') },
  ]
  return (
    <>
      <ul className="grid w-full gap-x-5 gap-y-3 @2xl:grid-cols-2">
        {notes.map((x) => (
          <li key={x.text} className="flex gap-2.5 text-footnote text-muted">
            <x.icon className="mt-0.5 h-4 w-4 shrink-0 text-accent-text" />
            {x.text}
          </li>
        ))}
      </ul>
      {account.message && <Note tone="warning">{account.message}</Note>}
      <Button
        disabled={!!busy}
        onClick={() => void run('login', () => call(C.panLogin, { body: { confirmed: true } }))}
      >
        {busy === 'login' ? <Spinner /> : <KeyRound className="h-4 w-4" />}
        {t('知道了，去授权')}
      </Button>
      <span className="text-caption text-subtle">{`bdpan ${cli.version || cli.path}`}</span>
    </>
  )
}

/** 拿到授权网页了：打开它点「同意」，再回来领一次。百度的流程就是这样，不能在后台一直问 */
function PendingStep({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const { authUrl, message } = data.account
  return (
    <>
      <Note>{t('打开授权网页，用百度账号登录并点「同意」。看到「授权成功」后回到这里点「我已授权」。')}</Note>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button onClick={() => window.open(authUrl, '_blank', 'noopener')}>
          <ExternalLink className="h-4 w-4" />
          {t('打开授权网页')}
        </Button>
        <Button
          variant="secondary"
          disabled={!!busy}
          onClick={() => void run('login', () => call(C.panLogin, { body: { confirmed: true } }))}
        >
          {busy === 'login' ? <Spinner /> : <Check className="h-4 w-4" />}
          {t('我已授权')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => void copyText(authUrl, { done: t('已复制'), fail: t('复制失败') })}
          title={t('在别的浏览器或手机上打开也行')}
        >
          <Copy className="h-4 w-4" />
          {t('复制网址')}
        </Button>
      </div>
      {message && <Note tone="warning">{message}</Note>}
    </>
  )
}
