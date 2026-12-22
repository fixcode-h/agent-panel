import { useState } from 'react'
import { t } from '@shared/i18n'
import type { FrpOverview } from '@shared/tools/frp/schema'
import { useStickToBottom } from '@/lib/useStickToBottom'
import { Segmented } from '@/components/ui/segmented'
import { PaneSection } from '../frame/ToolFrame'

type Which = 'frpc' | 'frps'

/** 日志：占满这一栏剩下的高度，默认看本机 frpc（实时推送），另一边是服务器上的 frps（点刷新才更新） */
export function FrpLogsSection({ data }: { data: FrpOverview }) {
  const [which, setWhich] = useState<Which>('frpc')
  const log = which === 'frpc' ? data.frpc.log : (data.frps?.log ?? [])
  const stick = useStickToBottom(which)
  return (
    <PaneSection
      title={t('日志')}
      hint={log.length > 0 && t('最近 {n} 行', { n: String(log.length) })}
      grow
      actions={
        <Segmented<Which>
          size="sm"
          label={t('看哪边的日志')}
          value={which}
          onChange={setWhich}
          options={[
            { id: 'frpc', label: t('本机 frpc') },
            { id: 'frps', label: t('服务器 frps') },
          ]}
        />
      }
      data-frp-logs={which}
    >
      {/* 高度由栏给、不由内容撑：日志再长也只在这个框里滚，不把上面的检查顶走 */}
      <div className="relative min-h-56 flex-1">
        <pre
          ref={stick.ref}
          className="absolute inset-0 overflow-auto rounded-lg bg-sel/30 p-3 font-mono text-caption whitespace-pre-wrap"
          data-frp-log
        >
          {log.length
            ? log.join('\n')
            : which === 'frpc'
              ? t('还没有日志：启动 frpc 后写在这里')
              : t('还没有日志：点上面「云服务器」的刷新，会把服务器上最近的日志一起取回来')}
        </pre>
      </div>
    </PaneSection>
  )
}
