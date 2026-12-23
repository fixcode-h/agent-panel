import { useEffect, useState } from 'react'
import { toast } from '@/lib/toast'
import {
  ArrowUpCircle,
  ChevronRight,
  CircleCheck,
  Download,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Undo2,
  Zap,
} from 'lucide-react'
import { compareVersions, minutesUntil, releasesSince, REPO, type AppRelease } from '@shared/version'
import { hhmm, pad2, ymd } from '@shared/datetime'
import {
  adoptRunningJob,
  forceInstallRelease,
  installRelease,
  loadCachedReleases,
  loadReleases,
  loadVersion,
  rollbackRelease,
  useAppUpdate,
} from '@/lib/app-update'
import { useBgJobs } from '@/lib/live/bg-jobs'
import { Markdown } from '@/components/tasks/Markdown'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { t } from '@shared/i18n'
import { AiFixButton } from '@/components/ui/ai-fix'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { LocalPackageButton } from './LocalPackageButton'
import { ReleaseChanges } from './ReleaseChanges'
import { JobsBeforeUpdate, RunningJobs } from './RunningJobs'

/** 更新说明里没有 @角色 */
const NO_TEAM = new Set<string>()
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`
/** 检查失败或限流时的手动下载入口 */
const RELEASES_URL = `https://github.com/${REPO}/releases`
/** 上次检查的时间：今天只写时分，别的日子带上日期 */
const checkedTime = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hm = hhmm(d)
  return d.toDateString() === new Date().toDateString() ? hm : `${day(iso)} ${hm}`
}
const day = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : ymd(d)
}
/** 发布这些包的时间：日期后面带上时分秒 */
const dateTime = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${day(iso)} ${hhmm(d)}:${pad2(d.getSeconds())}`
}

function Channel({ pre }: { pre: boolean }) {
  return (
    <Badge tone={pre ? 'warning' : 'success'} className="shrink-0 px-1.5 text-caption">
      {pre ? t('预览版') : t('正式版')}
    </Badge>
  )
}

/** 一个版本：标签、日期、更新说明（可展开），下载和切换 */
function ReleaseRow({
  r,
  current,
  canInstall,
  busy,
  onInstall,
}: {
  r: AppRelease
  current: string
  canInstall: boolean
  busy: boolean
  onInstall: (r: AppRelease) => void
}) {
  const [open, setOpen] = useState(false)
  const isCur = r.version === current
  const newer = compareVersions(r.version, current) > 0
  // 没有下载地址时（拼不出本平台的包）不给「下载」「更新」入口，只引导去 GitHub Releases
  const downloadable = !!(r.zipUrl || r.tarUrl)
  return (
    <li className="flex flex-col border-b py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <button
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
          title={t('查看更新说明')}
        >
          <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-subtle transition-transform', open && 'rotate-90')} />
          <span className="truncate font-mono text-body font-medium">{r.tag}</span>
        </button>
        <Channel pre={r.prerelease} />
        {isCur && (
          <Badge tone="accent" className="px-1.5 text-caption">
            {t('当前')}
          </Badge>
        )}
        <span className="font-mono text-xs text-subtle">{dateTime(r.publishedAt)}</span>
        <span className="ml-auto flex items-center gap-1.5">
          {downloadable ? (
            <a
              href={r.zipUrl || r.tarUrl}
              target="_blank"
              rel="noreferrer"
              title={r.size ? t('下载 zip 包（约 {size}）', { size: mb(r.size) }) : t('下载 zip 包')}
              className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-body text-muted hover:bg-sel hover:text-fg"
            >
              <Download className="h-3.5 w-3.5" />
              {t('下载')}
            </a>
          ) : (
            r.url && (
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-body text-muted hover:bg-sel hover:text-fg"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t('在 GitHub 上查看')}
              </a>
            )
          )}
          {!isCur && downloadable && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!canInstall || busy}
              onClick={() => onInstall(r)}
              title={canInstall ? t('下载并替换当前程序，数据会保留') : t('只有发布的包能在这里切换版本')}
            >
              {newer ? t('更新到此版本') : t('切换到此版本')}
            </Button>
          )}
        </span>
      </div>
      {open && (
        <div className="mt-2 ml-5 flex flex-col gap-2 rounded-lg bg-sel/50 px-4 py-3">
          <Markdown text={r.notes || t('没有更新说明。')} teamNames={NO_TEAM} compact className="release-notes" />
          {r.url && (
            <a
              href={r.url}
              target="_blank"
              rel="noreferrer"
              className="flex w-fit items-center gap-1 text-xs text-accent-text hover:underline"
            >
              {t('在 GitHub 上查看')}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}
    </li>
  )
}

/** 设置里的「版本更新」：当前版本、有没有新包、最近十个包（可下载、可切换） */
export function UpdateSection({
  autoCheck,
  onAutoCheckChange,
}: {
  autoCheck: boolean
  onAutoCheckChange: (on: boolean) => void
}) {
  const { data, loading, job, restarting } = useAppUpdate()
  const [bgJobs] = useBgJobs()
  const [confirm, setConfirm] = useState<AppRelease | null>(null)
  const [undo, setUndo] = useState(false)
  const [force, setForce] = useState(false)
  const current = data?.current ?? ''
  const canInstall = !!data?.packaged
  const running = job?.status === 'running' || !!restarting

  // 当前版本、是否发布包、上一个版本只读本地，任何时候都要显示；
  // 自动检查开关只管 /releases：关着时打开这里也不自动请求，只留「检查更新」按钮
  useEffect(() => {
    void loadVersion()
    if (autoCheck && !running) void loadReleases(true)
    // 不自动检查（或安装中）时也先显示上次检查的结果，免得「最近的版本」每次打开都是空的
    else void loadCachedReleases()
    // 只在打开时检查；安装中途不重新检查
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const install = (r: AppRelease) => {
    setConfirm(null)
    // 撞上「已经在更新」时 installRelease 会把那一次的进度放进 job，这里刷新页面也不会丢
    installRelease(r.tag).catch((e) => toast.error((e as Error).message))
  }
  const cur = data?.releases.find((r) => r.version === current)

  // 上次的更新还在跑（页面刷新过、上次没等到结束）：接管它，把进度和「强制更新」显示出来，
  // 否则界面看起来像什么都没发生，再点更新也只会收到一句「正在更新」
  useEffect(() => {
    if (job?.status === 'running' || restarting) return
    void adoptRunningJob().catch(() => {})
    // 只在打开时接一次；之后由 job 自己的轮询更新
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="flex flex-col gap-5">
      <Card as="section" padding="md" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-body text-subtle">{t('当前版本')}</span>
          <span className="font-mono text-heading font-semibold">
            {current ? `v${current.replace(/^v/, '')}` : '—'}
          </span>
          {cur ? <Channel pre={cur.prerelease} /> : current.includes('-dev') && <Channel pre />}
          {data && !data.packaged && <Badge className="px-1.5 text-caption">{t('从源码运行')}</Badge>}
          {data?.checkedAt && (
            <span className="ml-auto text-xs text-subtle">
              {t('上次检查 {time}', { time: checkedTime(data.checkedAt) })}
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            className={cn(!data?.checkedAt && 'ml-auto')}
            disabled={loading || running}
            onClick={() => loadReleases(true)}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {t('检查更新')}
          </Button>
        </div>

        {/* 包在 label 里：点文字也能切换，和设置里其他开关一致 */}
        <label className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1">
          <Switch aria-label={t('自动检查更新')} checked={autoCheck} onCheckedChange={onAutoCheckChange} />
          <span className="text-body">{t('自动检查更新')}</span>
          <span className="text-xs text-subtle">{t('打开页面时和页面开着时每小时检查一次；关掉后只保留手动检查')}</span>
        </label>

        {/* 这一版改了什么：更新完回来看一眼就知道新东西在哪 */}
        {cur && <ReleaseChanges label={t('本版更新内容')} releases={[cur]} />}

        {running ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-fg">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
                {restarting
                  ? t('已安装 v{version}，正在重启，完成后页面会自动刷新…', { version: restarting })
                  : `${job?.tag} · ${job?.phase}`}
              </span>
              {!restarting && job && job.total > 0 && (
                <span className="font-mono text-subtle">
                  {mb(job.received)} / {mb(job.total)}
                </span>
              )}
            </div>
            <Progress
              value={restarting ? 100 : job?.total ? Math.min(100, (job.received / job.total) * 90) : 5}
              label={t('更新进度')}
            />
            {/* 下载时写出正在用的来源和放弃过的来源：卡住时看得出在等谁、之前为什么换掉 */}
            {!restarting && job?.source && !job.waiting && (
              <p className="text-xs text-subtle">
                {t('下载来源：{source}', { source: job.source })}
                {job.attempts?.map((a) => (
                  <span key={a.source} className="block text-warning">
                    {t('已换掉 {source}：{error}', { source: a.source, error: a.error })}
                  </span>
                ))}
              </p>
            )}
            {!restarting && job?.waiting && (
              // 下载完了却还有任务、后台任务：不用一个个去停，直接停掉立刻更新
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="mr-auto text-xs text-subtle">
                  {t('新版本已经下载完，等正在执行的任务和后台任务结束后才会替换并重启；也可以现在强制更新。')}
                </span>
                <Button size="sm" variant="secondary" onClick={() => setForce(true)}>
                  <Zap className="h-3.5 w-3.5" />
                  {t('强制更新')}
                </Button>
                <div className="w-full">
                  <RunningJobs>{t('正在等这些后台任务做完：')}</RunningJobs>
                </div>
              </div>
            )}
          </div>
        ) : data?.error ? (
          <p className="text-body leading-relaxed text-warning">
            {data.error}
            {t('。可以稍后再试，或到')}{' '}
            <a href={RELEASES_URL} target="_blank" rel="noreferrer" className="underline">
              GitHub Releases
            </a>{' '}
            {t('手动下载。')}
            <AiFixButton
              variant="ghost"
              className="ml-1 h-6 px-1.5 align-middle text-xs"
              issue={{
                title: t('检查面板更新失败'),
                error: data.error,
                context: '面板从 GitHub Releases（fixcode-h/agent-panel）检查新版本时出错，常见原因是网络或代理。',
              }}
            />
          </p>
        ) : !data ? (
          loading ? (
            <p className="flex items-center gap-1.5 text-body text-subtle">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('正在检查…')}
            </p>
          ) : (
            // 关着自动检查时不会自动请求：点按钮之前没有结果，不能一直显示「正在检查」
            <p className="text-body text-subtle">{t('还没有检查过更新，点「检查更新」查看最新版本。')}</p>
          )
        ) : (
          <>
            {/* GitHub API 被限流 / 不可用时服务端退到 Release feed：这不是检查失败，提示要温和，别用失败的颜色 */}
            {data.source === 'feed' ? (
              <p className="flex flex-wrap items-center gap-1 text-body leading-relaxed text-subtle">
                <Info className="h-3.5 w-3.5 shrink-0" />
                {data.limitedUntil
                  ? t(
                      'GitHub 限制了 API 访问，已通过 Release feed 获取最新版本（{time}）；约 {minutes} 分钟后恢复完整列表，也可以到',
                      {
                        time: checkedTime(data.feedCheckedAt || data.checkedAt || ''),
                        minutes: minutesUntil(data.limitedUntil),
                      },
                    )
                  : t('GitHub API 暂时不可用，最新版本来自 Release feed（{time}），也可以到', {
                      time: checkedTime(data.feedCheckedAt || data.checkedAt || ''),
                    })}{' '}
                <a href={RELEASES_URL} target="_blank" rel="noreferrer" className="underline">
                  GitHub Releases
                </a>{' '}
                {t('查看。')}
              </p>
            ) : (
              data.limitedUntil && (
                <p className="flex flex-wrap items-center gap-1 text-body leading-relaxed text-subtle">
                  <Info className="h-3.5 w-3.5 shrink-0" />
                  {t('GitHub 暂时限制了访问，这里显示的是上次检查的结果；约 {minutes} 分钟后恢复，也可以到', {
                    minutes: minutesUntil(data.limitedUntil),
                  })}{' '}
                  <a href={RELEASES_URL} target="_blank" rel="noreferrer" className="underline">
                    GitHub Releases
                  </a>{' '}
                  {t('手动下载。')}
                </p>
              )
            )}
            {data.update ? (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-lg bg-accent-soft px-3.5 py-2.5">
                  <ArrowUpCircle className="h-4 w-4 shrink-0 text-accent-text" />
                  <span className="min-w-0 flex-1 text-body">
                    {t('有新版本')} <span className="font-mono font-medium">{data.update.tag}</span>
                    <span className="text-subtle"> · {dateTime(data.update.publishedAt)}</span>
                  </span>
                  {canInstall && data.update.tarUrl ? (
                    <Button size="sm" onClick={() => setConfirm(data.update!)}>
                      {t('更新到 {tag}', { tag: data.update.tag })}
                    </Button>
                  ) : (
                    <a
                      href={data.update.url || RELEASES_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-body text-accent-text hover:underline"
                    >
                      {t('到 GitHub Releases 下载')}
                    </a>
                  )}
                </div>
                {/* 跳过几版再更新时，中间每一版的改动都列出来，默认展开 */}
                <ReleaseChanges
                  label={t('新版本更新内容')}
                  releases={releasesSince(data.releases, current, data.update)}
                  defaultOpen
                />
              </>
            ) : loading ? (
              // 已经读到本地版本、正在问 GitHub：不能显示成「还没有检查」
              <p className="flex items-center gap-1.5 text-body text-subtle">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t('正在检查…')}
              </p>
            ) : data.checkedAt || data.source ? (
              <p className="flex items-center gap-1.5 text-body text-success">
                <CircleCheck className="h-4 w-4" />
                {t('已是最新版本')}
              </p>
            ) : (
              // 只读到了本地版本（自动检查关着），还没问过 GitHub：不能说成「已是最新」
              <p className="text-body text-subtle">{t('还没有检查过更新，点「检查更新」查看最新版本。')}</p>
            )}
          </>
        )}

        <p className="text-xs leading-relaxed text-subtle">
          {canInstall
            ? t(
                '更新会下载 GitHub 上的包，替换程序文件后自动重启；data 目录里的数据会保留。有任务在执行、后台任务在跑时会先下载，等它们结束后再替换。连不上 GitHub 时，可以先下载好安装包，再用「用本地安装包更新」。',
              )
            : t('从源码运行时请用 git 拉取更新；这里可以查看和下载发布的包。')}
          {current.includes('-dev') && ' ' + t('当前是预览版，会提示所有更新的包；正式版只提示正式版。')}
        </p>
        {canInstall && (
          <div className="flex flex-wrap items-center gap-2">
            {data?.previous && data.previous !== current && (
              // 更新前留下的版本：新版本有问题时可以直接换回去，不用重新下载
              <Button size="sm" variant="ghost" className="w-fit" disabled={running} onClick={() => setUndo(true)}>
                <Undo2 className="h-3.5 w-3.5" />
                {t('回到上一个版本 v{version}', { version: data.previous })}
              </Button>
            )}
            {/* 离线、连不上 GitHub 时：用已经下载到本机的安装包更新 */}
            <LocalPackageButton current={current} disabled={running} />
          </div>
        )}
      </Card>

      <section className="flex flex-col">
        <h3 className="pb-1 text-xs font-medium text-subtle">{t('最近的版本')}</h3>
        {data?.releases.length ? (
          <ul className="flex flex-col">
            {data.releases.map((r) => (
              <ReleaseRow
                key={r.tag}
                r={r}
                current={current}
                canInstall={canInstall}
                busy={running}
                onInstall={setConfirm}
              />
            ))}
          </ul>
        ) : (
          <p className="py-3 text-body text-subtle">
            {loading
              ? t('正在读取…')
              : data?.checkedAt || data?.source
                ? t('暂时没有读到发布的包。')
                : t('点「检查更新」读取最近的版本。')}
          </p>
        )}
      </section>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={
          confirm && compareVersions(confirm.version, current) > 0
            ? t('更新到 {tag}？', { tag: confirm?.tag ?? '' })
            : t('切换到 {tag}？', { tag: confirm?.tag ?? '' })
        }
        description={
          confirm && compareVersions(confirm.version, current) < 0
            ? t(
                '会下载这个较旧的包并替换当前程序，然后自动重启。旧版本可能读不懂新版本写的部分数据，建议先备份 data 目录。',
              )
            : t('会下载这个包并替换当前程序，然后自动重启。data 目录里的数据会保留。')
        }
        extra={<JobsBeforeUpdate />}
        confirmText={confirm && compareVersions(confirm.version, current) > 0 ? t('更新') : t('切换')}
        onConfirm={() => confirm && install(confirm)}
      />
      <ConfirmDialog
        open={undo}
        onOpenChange={setUndo}
        title={t('回到 v{version}？', { version: data?.previous ?? '' })}
        description={t('会换回更新前的程序文件，然后自动重启，数据会保留。之后还可以再换回当前版本。')}
        extra={<RunningJobs stopping>{t('会先停掉这些正在跑的后台任务，想让它们做完就等会儿再换：')}</RunningJobs>}
        confirmText={t('回到上一个版本')}
        onConfirm={() => {
          setUndo(false)
          // 上面列出来了还点，就是同意停掉
          rollbackRelease(bgJobs.some((j) => j.status === 'running')).catch((e) => toast.error((e as Error).message))
        }}
      />
      <ConfirmDialog
        open={force}
        onOpenChange={setForce}
        title={t('强制更新？')}
        description={t(
          '会中断所有正在执行的 Agent 对话，没做完的内容可能丢失；然后马上替换程序文件并重启，data 目录里的数据会保留。',
        )}
        extra={<RunningJobs stopping>{t('也会停掉这些后台任务，没做完的要重新开始：')}</RunningJobs>}
        confirmText={t('强制更新')}
        onConfirm={() => {
          setForce(false)
          forceInstallRelease().catch((e) => toast.error((e as Error).message))
        }}
      />
    </div>
  )
}
