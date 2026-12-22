import type { ReactNode } from 'react'
import { Check, Copy, Download, ExternalLink, KeyRound, RotateCw } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { BDPAN_HOME, BDPAN_MIN_VERSION } from '@shared/tools/baidu-pan/cli'
import { call } from '@/lib/api/call'
import { copyText } from '@/lib/copy-text'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/status-pill'
import type { PanPage } from './use-baidu-pan'

/** 引导里的一步：做完打勾，没轮到的变淡 */
function Step({
  n,
  title,
  state,
  children,
}: {
  n: number
  title: string
  state: 'done' | 'now' | 'later'
  children?: ReactNode
}) {
  return (
    <li className={cn('flex gap-3', state === 'later' && 'opacity-50')} data-pan-step={`${n}-${state}`}>
      <span
        className={cn(
          'mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-caption font-medium',
          state === 'done' ? 'bg-success/12 text-success' : 'bg-sel text-muted',
        )}
      >
        {state === 'done' ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h4 className="text-body font-medium leading-7">{title}</h4>
        {children}
      </div>
    </li>
  )
}

/** 还不能用的时候：先装百度官方命令行，再授权自己的网盘。两步都要用户点了才做 */
export function PanSetupCard({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const { cli, account } = data
  const installed = cli.installed && !cli.tooOld
  return (
    <Card padding="lg" className="flex flex-col gap-5" data-pan-setup>
      <div className="flex flex-col gap-1">
        <h3 className="text-heading font-semibold">{t('用之前先做两步')}</h3>
        <p className="text-body text-muted">
          {t('下载走百度官方出的命令行工具 bdpan，用你自己的账号，不经过任何第三方解析站。')}
        </p>
      </div>
      <ol className="flex flex-col gap-6">
        <Step n={1} title={t('安装百度官方命令行 bdpan')} state={installed ? 'done' : 'now'}>
          {installed ? (
            <p className="text-caption text-subtle">{t('已安装 {version}', { version: cli.version || cli.path })}</p>
          ) : (
            <InstallStep page={page} />
          )}
        </Step>
        <Step n={2} title={t('授权你的百度网盘')} state={installed ? 'now' : 'later'}>
          {installed && account.state === 'checking' && (
            <p className="flex items-center gap-2 text-body text-muted">
              <Spinner />
              {t('正在查登录状态')}
            </p>
          )}
          {installed && account.state === 'pending' && <PendingStep page={page} />}
          {installed && account.state === 'error' && (
            <>
              <p className="text-body text-warning">
                {t('查不到登录状态：{error}', { error: account.message || t('没有返回原因') })}
              </p>
              <Button
                variant="secondary"
                className="w-fit"
                disabled={!!busy}
                onClick={() => void run('refresh', () => call(C.panRefresh, { body: {} }))}
              >
                <RotateCw className="h-4 w-4" />
                {t('再查一次')}
              </Button>
            </>
          )}
          {installed && account.state === 'out' && (
            <>
              <ul className="flex list-disc flex-col gap-1 pl-4 text-body text-muted">
                <li>{t('只在自己的电脑上授权；公用电脑用完要点「退出登录」')}</li>
                <li>{t('bdpan 只操作网盘里「我的应用数据/bdpan」这个文件夹，别的文件它不动')}</li>
                <li>{t('凭据由 bdpan 加密存在这台电脑上，面板不读取也不上传')}</li>
                <li>{t('重要的资料请另外留一份备份')}</li>
              </ul>
              {account.message && <p className="text-caption text-warning">{account.message}</p>}
              <Button
                className="w-fit"
                disabled={!!busy}
                onClick={() => void run('login', () => call(C.panLogin, { body: { confirmed: true } }))}
              >
                {busy === 'login' ? <Spinner /> : <KeyRound className="h-4 w-4" />}
                {t('知道了，去授权')}
              </Button>
            </>
          )}
        </Step>
      </ol>
    </Card>
  )
}

function InstallStep({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const { cli } = data
  if (!cli.supported && !cli.installed)
    return <p className="text-body text-warning">{t('百度还没有出这个系统的 bdpan，这个小工具暂时用不了。')}</p>
  if (cli.installing)
    return (
      <div className="flex max-w-[420px] flex-col gap-2">
        <Progress
          label={t('安装进度')}
          value={cli.installing.percent}
          indeterminate={cli.installing.percent < 0}
          tone="run"
        />
        <span className="text-caption text-muted">
          {cli.installing.step}
          {cli.installing.percent >= 0 && ` ${cli.installing.percent}%`}
        </span>
      </div>
    )
  return (
    <>
      <p className="text-body text-muted">
        {cli.tooOld
          ? t('现在装的是 {version}，需要 {min} 以上，重新装一次就行。', {
              version: cli.version,
              min: BDPAN_MIN_VERSION,
            })
          : t('点一下面板会从百度的服务器下载安装器（约 15 MB），和官方公布的校验值对上了才运行。')}{' '}
        <a href={BDPAN_HOME} target="_blank" rel="noreferrer" className="text-accent-text hover:underline">
          {t('看看它是什么')}
        </a>
      </p>
      {cli.error && <p className="text-caption break-all text-danger">{cli.error}</p>}
      <Button
        className="w-fit"
        disabled={!!busy}
        onClick={() => void run('install', () => call(C.panInstall, { body: {} }))}
      >
        <Download className="h-4 w-4" />
        {cli.tooOld ? t('更新 bdpan') : t('下载并安装')}
      </Button>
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
      <p className="text-body text-muted">
        {t('打开授权网页，用百度账号登录并点「同意」。看到「授权成功」后回到这里点「我已授权」。')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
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
      {message && <p className="text-caption text-warning">{message}</p>}
    </>
  )
}
