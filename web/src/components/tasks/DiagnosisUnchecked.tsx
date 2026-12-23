import type { Diagnosis } from '@shared/bug/diagnosis-schema'
import { t } from '@shared/i18n'
import { StatusPill } from '@/components/ui/status-pill'

/**
 * 没通过面板核对、照样交给你看的一版（shared/bug/unchecked.ts）：退回到上限时最后一版原样摆出来，
 * 这里列出没过的条目（面板退回给它的原话，不翻译），让你知道哪几处没核过；底下的确认、退回照常能点
 */
export function UncheckedNotice({ d }: { d: Diagnosis }) {
  const list = d.unchecked ?? []
  if (!list.length) return null
  return (
    <div data-diagnosis-unchecked className="mb-3 rounded-lg border border-line bg-card px-3 py-2 text-body">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusPill tone="err">{t('未通过核对')}</StatusPill>
        <span className="min-w-0 flex-1 basis-64 text-muted">
          {t(
            '退回了几次还是有 {n} 处没过，面板把最后一版原样给你看：下面这几处没有核实过，你可以照样确认，或者退回让它改',
            {
              n: list.length,
            },
          )}
        </span>
      </div>
      <ol className="mt-2 max-h-48 list-decimal space-y-1.5 overflow-y-auto rounded-md bg-panel py-2 pr-2 pl-7 text-caption text-muted">
        {list.map((x) => (
          <li key={x} className="break-words whitespace-pre-wrap">
            {x}
          </li>
        ))}
      </ol>
    </div>
  )
}
