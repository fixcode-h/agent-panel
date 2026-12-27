import { useState } from 'react'
import { Download, RotateCw, ShieldAlert, ShieldCheck, TriangleAlert, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppProxyJob, AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu'
import { StopSteps, ToolSteps } from '../frame/ToolSteps'
import { Notice } from './bits'
import { pageActions, type AppProxyPage } from './use-app-proxy'

/** 正在装 / 卸的步骤；没成时写明原因，能再点一次 */
export function SetupJob({ page, job, className }: { page: AppProxyPage; job: AppProxyJob; className?: string }) {
  const act = pageActions(page)
  const again = job.kind === 'install' ? act.install : act.uninstall
  return (
    <div
      className={cn('@container flex flex-col gap-3 text-fg', className)}
      data-app-proxy-job={job.running ? 'run' : 'end'}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-body font-semibold">{job.kind === 'install' ? t('安装接管组件') : t('卸载接管组件')}</h3>
        <span className="ml-auto flex min-w-0 items-center">
          {job.running ? (
            <StopSteps job={job} onCancel={() => void act.cancelJob()} />
          ) : (
            <IconButton icon={X} label={t('收起')} onClick={() => void act.clearJob()} />
          )}
        </span>
      </div>
      <ToolSteps steps={job.steps} columns />
      {!job.running && job.error && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 text-body whitespace-pre-line text-danger">{job.error}</p>
          <Button size="sm" variant="secondary" disabled={page.busy.includes('install')} onClick={() => void again()}>
            <RotateCw className="h-3.5 w-3.5" />
            {t('再试一次')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** 影响整份名单的提醒：组件没装、停了，内核没起来，别的代理没拦 */
export function SetupNotices({ page, o }: { page: AppProxyPage; o: AppProxyOverview }) {
  const act = pageActions(page)
  const { capture, kernel, job } = o
  if (job)
    return (
      <div className="shrink-0 border-b px-4 py-4 md:px-5">
        <SetupJob page={page} job={job} />
      </div>
    )
  const install = (label: string) => (
    <Button size="sm" variant="primary" disabled={page.busy.includes('install')} onClick={() => void act.install()}>
      <Download className="h-3.5 w-3.5" />
      {label}
    </Button>
  )
  if (capture.state === 'missing')
    return (
      <Notice
        tone="err"
        icon={ShieldAlert}
        data-app-proxy-capture="missing"
        title={t('没装接管组件，名单里的程序现在直接上网')}
        actions={capture.supported && install(t('安装'))}
      >
        {capture.supported
          ? t('装好后名单马上起作用，之前的设置都还在。')
          : t('现在只支持 Windows，在这台电脑上名单不起作用。')}
      </Notice>
    )
  return (
    <>
      {capture.state === 'error' ? (
        <Notice
          tone="err"
          icon={TriangleAlert}
          data-app-proxy-capture="error"
          title={t('接管组件没在运行，名单里的程序暂时走不了代理')}
          actions={install(t('重新安装'))}
        >
          {capture.detail}
        </Notice>
      ) : (
        capture.detail && <Notice tone="idle" icon={Download} title={capture.detail} actions={install(t('重新安装'))} />
      )}
      {kernel.state === 'error' && (
        <Notice tone="err" icon={TriangleAlert} data-app-proxy-kernel="error" title={t('代理内核没在运行')}>
          {kernel.error}
        </Notice>
      )}
    </>
  )
}

/** 左栏最底下：接管组件的现状，点开能重新安装、卸载 */
export function CaptureRow({ page, o }: { page: AppProxyPage; o: AppProxyOverview }) {
  const act = pageActions(page)
  const [removing, setRemoving] = useState(false)
  const { capture } = o
  const ok = capture.state === 'running' || capture.state === 'stopped'
  const text = {
    running: t('接管组件运行中'),
    stopped: o.config.programs.length ? t('接管组件停着') : t('接管组件已装好'),
    starting: t('接管组件正在启动'),
    error: t('接管组件出错了'),
    missing: t('接管组件没装'),
  }[capture.state]
  const Icon = ok ? ShieldCheck : ShieldAlert
  return (
    <div className="mt-auto border-t p-2">
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-footnote text-muted hover:bg-hover"
            data-app-proxy-engine={capture.state}
            title={ok && capture.full ? t('跟着 Windows 启动，面板关着也照样走代理') : undefined}
          >
            <Icon className={cn('h-3.5 w-3.5 shrink-0', ok ? 'text-success' : 'text-danger')} />
            <span className="min-w-0 truncate">{text}</span>
            {capture.state !== 'missing' && (
              <span className="ml-auto shrink-0 font-mono text-caption text-subtle">
                {capture.engine} {capture.version}
              </span>
            )}
          </button>
        </MenuTrigger>
        <MenuContent align="start">
          <MenuItem disabled={!capture.supported || !!o.job?.running} onSelect={() => void act.install()}>
            {capture.state === 'missing' ? t('安装') : t('重新安装')}
          </MenuItem>
          {capture.state !== 'missing' && (
            <>
              <MenuItem onSelect={() => void act.logs()}>{t('打开日志文件夹')}</MenuItem>
              <MenuSeparator />
              <MenuItem danger disabled={!!o.job?.running} onSelect={() => setRemoving(true)}>
                {t('卸载')}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={removing}
        title={t('卸载接管组件？')}
        description={
          o.config.programs.length
            ? t('卸掉后名单里的 {n} 个程序会恢复直接上网，不再走代理。名单和代理设置会留着，装回来还能用。', {
                n: o.config.programs.length,
              })
            : t('驱动、两个服务和防火墙规则都会去掉。代理设置会留着，装回来还能用。')
        }
        confirmText={t('卸载')}
        onOpenChange={setRemoving}
        onConfirm={async () => {
          setRemoving(false)
          await act.uninstall()
        }}
      />
    </div>
  )
}
