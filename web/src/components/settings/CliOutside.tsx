import type { CliDefinition } from '@shared/clis'
import { OUTSIDE_WHEN_LABEL, outsideLabel, outsideWrites, type OutsideWhen } from '@shared/cli/outside'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Group } from './parts'

// ${ENV:-默认值} 只显示默认值：用户一般没设这个环境变量
const shown = (file: string) => file.replace(/\$\{\w+:-([^}]*)\}/g, '$1')

/** 自动发生的（每次执行、用自定义 API 时）标成提醒色，用户自己操作才写的和只清理的不强调 */
const TONE: Record<OutsideWhen, string> = {
  run: 'text-warning',
  api: 'text-warning',
  login: 'text-subtle',
  user: 'text-subtle',
  cleanup: 'text-success',
}

/**
 * 「面板会动这个 Agent 的哪些地方」（ADR 0104）：面板的内容只在启动 Agent 时带过去，不往它的目录里放；
 * 剩下的例外从 CLI 定义算出来（shared/cli/outside.ts），照实列给用户，服务端的外写入口也只放行这几种。
 */
export function CliOutside({ def }: { def: CliDefinition }) {
  const list = outsideWrites(def)
  if (!list.length) return null
  return (
    <Group title={t('面板会动它的哪些地方')}>
      <p className="pb-2 text-footnote leading-relaxed text-muted">
        {t(
          '面板的技能、全局说明、钩子和工具只在启动 {cli} 时带过去，不放进它自己的目录，你在终端里直接用 {cli} 不受影响。下面是仅有的例外。',
          { cli: def.name },
        )}
      </p>
      <Card as="ul" className="flex flex-col divide-y overflow-hidden">
        {list.map((w) => {
          const l = outsideLabel(w)
          return (
            <li key={w.what} className="flex flex-col gap-0.5 px-4 py-2.5">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="text-body">{l.title}</span>
                <span className={cn('ml-auto text-footnote', TONE[w.when])}>{OUTSIDE_WHEN_LABEL[w.when]()}</span>
              </div>
              <span className="text-footnote text-subtle">{l.desc}</span>
              <span className="truncate font-mono text-footnote text-subtle" title={w.files.map(shown).join('\n')}>
                {w.files.map(shown).join('、')}
              </span>
            </li>
          )
        })}
      </Card>
    </Group>
  )
}
