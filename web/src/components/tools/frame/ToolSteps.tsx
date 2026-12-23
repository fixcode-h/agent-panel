import { Check, Circle, Minus, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { StepJob, ToolStep } from '@shared/tools/step-job'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/status-pill'

/** 工具页里要一阵子的事（部署、安装、下载、连通测试）共用的步骤清单：每步一行，跑着的带进度，失败的带处理办法 */
export function ToolSteps({ steps, columns }: { steps: ToolStep[]; columns?: boolean }) {
  return (
    // columns：放在整宽的一条里时分几列（先竖着读完一列再到下一列），免得又高又空
    <ol className={columns ? 'gap-x-10 @3xl:columns-2 @6xl:columns-3' : 'flex flex-col gap-2'} data-tool-steps>
      {steps.map((s) => (
        <li
          key={s.id}
          className={cn('flex min-w-0 items-start gap-2.5', columns && 'break-inside-avoid pb-2')}
          data-step={s.id}
          data-state={s.state}
        >
          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
            {s.state === 'ok' ? (
              <Check className="h-4 w-4 text-success" aria-label={t('完成')} />
            ) : s.state === 'fail' ? (
              <X className="h-4 w-4 text-danger" aria-label={t('失败')} />
            ) : s.state === 'run' ? (
              <Spinner className="h-3 w-3 text-run" />
            ) : s.state === 'skip' ? (
              <Minus className="h-4 w-4 text-subtle" aria-label={t('跳过')} />
            ) : (
              <Circle className="h-3.5 w-3.5 text-subtle" aria-label={t('等待')} />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className={s.state === 'wait' || s.state === 'skip' ? 'text-body text-muted' : 'text-body'}>
                {s.title}
              </span>
              {s.detail && <span className="min-w-0 truncate text-caption text-subtle">{s.detail}</span>}
            </div>
            {s.state === 'run' && s.percent !== undefined && (
              <Progress
                value={s.percent < 0 ? 0 : s.percent}
                indeterminate={s.percent < 0}
                tone="run"
                size="xs"
                label={s.title}
              />
            )}
            {s.hint && <p className="text-caption whitespace-pre-line text-warning">{s.hint}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** 步骤作业在跑时放在标题右边：能停就给「取消」，这一步停不下来就写明原因 */
export function StopSteps({ job, onCancel }: { job: StepJob; onCancel: () => void }) {
  if (job.noCancel)
    return (
      <span className="min-w-0 text-caption text-subtle" data-tool-steps-locked>
        {job.noCancel}
      </span>
    )
  return (
    <Button variant="secondary" size="sm" data-tool-steps-cancel onClick={onCancel}>
      {t('取消')}
    </Button>
  )
}
