import { Loader2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { jobProgress, useBgJobs } from '@/lib/live/bg-jobs'

/** 列出来的最多这么多个，再多只写还有几个 */
const SHOW = 5

/**
 * 面板要更新、重启时，把正在跑的后台任务列出来（ADR 0075）：重启会让它们断在半路。
 * children 说它们会怎么样（等它们做完，还是停掉）；stopping 时把停不下来的标明原因。没有在跑的就不占地方
 */
export function RunningJobs({ children, stopping }: { children: React.ReactNode; stopping?: boolean }) {
  const [jobs] = useBgJobs()
  const running = jobs.filter((j) => j.status === 'running')
  if (!running.length) return null
  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg bg-sel/50 px-3 py-2.5 text-body"
      data-running-jobs={running.length}
    >
      <p className="leading-relaxed text-muted">{children}</p>
      <ul className="flex flex-col gap-1">
        {running.slice(0, SHOW).map((j) => (
          <li key={j.id} className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
              <span className="min-w-0 flex-1 truncate">{j.title}</span>
              <span className="max-w-[45%] shrink-0 truncate text-caption text-subtle">{jobProgress(j)}</span>
            </span>
            {stopping && j.noCancel && <span className="pl-5.5 text-caption text-warning">{j.noCancel}</span>}
          </li>
        ))}
      </ul>
      {running.length > SHOW && (
        <span className="pl-5.5 text-caption text-subtle">{t('还有 {n} 个', { n: running.length - SHOW })}</span>
      )}
    </div>
  )
}

/** 确认更新时的那一条：不用先去停，更新会自己等 */
export const JobsBeforeUpdate = () => (
  <RunningJobs>
    {t('这些后台任务还在跑，新版本准备好以后会等它们做完再替换并重启；不想等，到时候可以点「强制更新」：')}
  </RunningJobs>
)
