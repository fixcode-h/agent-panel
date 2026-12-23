import { TriangleAlert } from 'lucide-react'
import type { DataGap } from '@shared/data'
import type { DataChoice } from '@shared/version'
import { hhmm, ymd } from '@shared/datetime'
import { t } from '@shared/i18n'
import { Segmented } from '@/components/ui/segmented'

/** 备份的时间点：要写到分钟，用户靠它判断哪些对话在里面 */
export const backupTime = (iso: string) => `${ymd(new Date(iso))} ${hhmm(new Date(iso))}`

/** 确认时带给服务端的选择：没有备份可还原的只有「只换程序」一条路，不用用户点；还没选的返回 undefined（确认按钮点不了） */
export const pickedChoice = (gap: DataGap | undefined, picked: DataChoice | ''): DataChoice | undefined =>
  gap && !gap.backup ? 'keep' : picked || undefined

/** 会缺的东西一条一句（退回前的确认框、页面顶部的还原提示共用） */
export function LostList({ items }: { items: string[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4.5 leading-relaxed">
      {items.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  )
}

/**
 * 要换成的那个旧版本读不全现在的数据：写明会看不到什么，让用户选只换程序还是连数据一起回到升级前。
 * 两种都有代价，所以不预选，由用户自己点
 */
export function DataGapNotice({
  gap,
  version,
  picked,
  onPick,
}: {
  gap: DataGap
  version: string
  picked: DataChoice | ''
  onPick: (v: DataChoice) => void
}) {
  if (gap.reads === undefined)
    return (
      <div className="flex flex-col gap-1.5 rounded-lg bg-warning/10 px-3 py-2.5 text-body leading-relaxed">
        <p>
          {t(
            '认不出 v{version} 能读哪一版数据（早期的包里没写），不确定换过去能不能看到全部对话和设置。建议先到「设置 → 数据」导出一份备份。',
            { version },
          )}
        </p>
      </div>
    )
  const at = gap.backup ? backupTime(gap.backup.at) : ''
  return (
    <div className="flex flex-col gap-2.5 text-body" data-data-gap={gap.backup ? 'backup' : 'none'}>
      <div className="flex flex-col gap-1.5 rounded-lg bg-warning/10 px-3 py-2.5">
        <p className="flex items-start gap-1.5 leading-relaxed">
          <TriangleAlert className="mt-1 h-3.5 w-3.5 shrink-0 text-warning" />
          {t('数据已经升级到第 {current} 版，v{version} 只认得到第 {reads} 版。换过去以后：', {
            current: gap.current,
            version,
            reads: gap.reads,
          })}
        </p>
        <LostList items={gap.lost} />
      </div>
      {gap.backup ? (
        <>
          <Segmented<DataChoice | ''>
            fill
            label={t('数据怎么办')}
            value={picked}
            onChange={(v) => v && onPick(v)}
            options={[
              { id: 'keep', label: t('只换程序') },
              { id: 'restore', label: t('连数据一起回到升级前') },
            ]}
          />
          <p className="leading-relaxed text-subtle">
            {picked === 'restore'
              ? t(
                  '设置、项目和对话回到 {time} 数据升级之前的样子，那之后的新对话和改动就看不到了。现在这份会先另存，以后更新回新版，在「设置 → 数据」里能换回来。附件、对话的工作目录和插件数据不动。',
                  { time: at },
                )
              : picked === 'keep'
                ? t('数据留在现在的样子，上面这些看不到或者要重来；以后更新回新版还在。')
                : t('升级数据之前（{time}）留了一份备份，可以连数据一起换回去。先选一种再继续。', { time: at })}
          </p>
        </>
      ) : (
        <p className="leading-relaxed text-subtle">{gap.noBackup}</p>
      )}
    </div>
  )
}
