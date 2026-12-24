import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { costText, type BucketCost } from '@shared/spend/bucket'
import { formatTokens, type UsageBucket, type UsageTotal } from '@shared/usage'
import { cn } from '@/lib/utils'

/** 千分位：精确原值放 title，表格里显示短格式 */
export const num = (n: number) => Math.round(n).toLocaleString()

export interface UsageRow {
  b: UsageBucket
  /** 第一列显示的，和它放不下时悬停看的全文 */
  name: ReactNode
  title?: string
}

/** 一行 / 合计行的金额，和它是怎么来的（悬停看） */
export interface RowCost {
  cost: BucketCost
  notes: string[]
}

/** 数字单元格：短格式 + 鼠标移上去看精确值，等宽字体对齐；minor 的几列窄屏收起来 */
function Num({ value, minor, className }: { value: number; minor?: boolean; className?: string }) {
  return (
    <td
      className={cn('px-2.5 text-right font-mono tabular-nums', minor && 'hidden sm:table-cell', className)}
      title={num(value)}
    >
      {formatTokens(value)}
    </td>
  )
}

function Head({ children, minor }: { children: ReactNode; minor?: boolean }) {
  return <th className={cn('px-2.5 py-2 text-right font-medium', minor && 'hidden sm:table-cell')}>{children}</th>
}

/**
 * 用量明细表，按时间和按项目 / 对话 / 角色 / CLI / 供应商 / 模型分组共用：第一列是日期或名字，其余列和合计都一样，
 * 费用走同一个 costOf，不会出现第二套口径。
 */
export function UsageTable({
  head,
  rows,
  total,
  costOf,
  tasks,
  steps,
}: {
  /** 第一列的表头 */
  head: string
  rows: UsageRow[]
  total: UsageTotal
  costOf: (b: UsageTotal) => RowCost
  /** 对话数那一列的表头；不传就没有这一列（按对话分组时一行就是一条对话） */
  tasks?: string
  /** 子任务和节点的次数：只有按 CLI 时才数（见 shared/usage.ts 的 stepSamples） */
  steps?: boolean
}) {
  const cells = (b: UsageTotal, pad: string) => {
    const { cost, notes } = costOf(b)
    return (
      <>
        <Num value={b.inputTokens} className={pad} />
        <Num value={b.outputTokens} className={pad} />
        <Num value={b.cacheReadTokens} className={pad} minor />
        <Num value={b.cacheWriteTokens} className={pad} minor />
        <td
          className={cn('px-2.5 text-right font-mono tabular-nums', pad)}
          title={[costText(cost), ...notes].join('\n')}
        >
          {cost.amount === null ? <span className="font-sans text-subtle">{costText(cost)}</span> : costText(cost)}
        </td>
        {tasks && <Num value={b.tasks} className={pad} minor />}
        <Num value={b.turns} className={pad} minor />
        {steps && <Num value={b.steps ?? 0} className={pad} minor />}
      </>
    )
  }
  return (
    <table className="w-full text-footnote [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
      <thead>
        <tr className="sticky top-0 z-10 border-b bg-card text-left text-caption text-subtle">
          <th className="px-2.5 py-2 font-medium">{head}</th>
          <Head>{t('输入')}</Head>
          <Head>{t('输出')}</Head>
          <Head minor>{t('缓存命中')}</Head>
          <Head minor>{t('缓存写入')}</Head>
          <Head>{t('费用')}</Head>
          {tasks && <Head minor>{tasks}</Head>}
          <Head minor>{t('轮数')}</Head>
          {steps && <Head minor>{t('子任务和节点')}</Head>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ b, name, title }) => (
          <tr key={b.key} className="border-b last:border-b-0 hover:bg-sel/30">
            <td className="max-w-[280px] truncate px-2.5 py-1.5" title={title}>
              {name}
            </td>
            {cells(b, 'py-1.5')}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t bg-field/60 font-medium">
          <td className="px-2.5 py-2">{t('合计')}</td>
          {cells(total, 'py-2')}
        </tr>
      </tfoot>
    </table>
  )
}
