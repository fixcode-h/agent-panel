import { useState } from 'react'
import { dataContract as D } from '@shared/api-contract/data'
import { DATA_KINDS, type ImportRecord, type SwapWhy } from '@shared/data'
import { formatBytes } from '@shared/memory'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { backupTime } from './DataGapNotice'

/** 类别的显示名；备份是用户选的文件，里面可能有这一版不认识的类别，照原样显示 */
export const kindLabel = (k: string) => DATA_KINDS.find((x) => x.id === k)?.label ?? k

/** 这一份是什么时候换下来的 */
const WHY: Record<SwapWhy, string> = {
  import: t('导入数据之前的'),
  rollback: t('退回旧版本之前的'),
  restore: t('还原升级前备份之前的'),
  back: t('换回旧数据之前的'),
}

/**
 * 换下来的旧数据：导入、退回旧版本、还原备份时现有的那份都留在 backup 里，可以在这里整份换回来
 * （以前要退出面板、自己把里面的内容拷回数据目录）。下面一行是升级数据格式前自动留的备份占了多少
 */
export function OldData({ items, onChanged }: { items: ImportRecord[]; onChanged: () => Promise<void> }) {
  const [asking, setAsking] = useState<ImportRecord | null>(null)
  // 问不到只是少一行占用说明
  const version = useResource(() => call(D.version))
  const backups = version.data?.backups ?? []
  const restore = async () => {
    if (!asking) return
    try {
      await call(D.importsRestore, { body: { dir: asking.dir } })
      toast.success(t('已经换回来，正在刷新'))
      setTimeout(() => location.reload(), 600)
    } catch (e) {
      toast.error((e as Error).message, { duration: Infinity })
      // 没换成的那种失败会多出一条记录，说明旧数据在哪
      await onChanged()
    } finally {
      setAsking(null)
    }
  }
  return (
    <>
      {!!items.length && (
        <div className="flex flex-col gap-2">
          <p className="text-body leading-relaxed text-subtle">
            {t(
              '导入数据、退回旧版本、还原备份时换下来的数据留在这里，只留最近 3 份。「换回这份」会整份换回来，现在的这份再留下；不需要了可以直接删掉目录。',
            )}
          </p>
          <Card className="overflow-hidden">
            {items.map((i) => (
              <div key={i.dir} className="flex items-center gap-3 border-b px-3.5 py-2.5 last:border-b-0">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-body">
                    {WHY[i.why]}
                    <span className="text-subtle">
                      {' · '}
                      {i.kinds.map(kindLabel).join(t('、'))}
                      {' · '}
                      {backupTime(i.at)}
                    </span>
                  </span>
                  <span className="font-mono text-footnote break-all text-muted">{i.dir}</span>
                  {i.state === 'stuck' && (
                    <span className="text-footnote text-warning">
                      {t('这次没做完，原来的数据还没换回来，重启面板会再试一次：{error}', { error: i.error ?? '' })}
                    </span>
                  )}
                </span>
                {i.state === 'kept' && (
                  <Button size="sm" variant="secondary" onClick={() => setAsking(i)}>
                    {t('换回这份')}
                  </Button>
                )}
              </div>
            ))}
          </Card>
        </div>
      )}
      {!!backups.length && (
        <p className="text-body leading-relaxed text-subtle">
          {t(
            '面板更新时数据格式有变化的，升级前会自动留一份备份，退回旧版本时可以用它把数据一起换回去。现在有 {n} 份，占 {size}，在 {dir}。',
            { n: backups.length, size: formatBytes(backups.reduce((n, b) => n + b.stored, 0)), dir: version.data!.dir },
          )}
        </p>
      )}
      <ConfirmDialog
        open={!!asking}
        onOpenChange={(o) => !o && setAsking(null)}
        title={t('换回这份数据？')}
        description={
          asking
            ? t(
                '{kinds}会整份换成 {time} 换下来的那份，那之后的新对话和改动就看不到了。现在的这份会留在数据目录的 backup 里，还能再换回来。换好后页面会刷新。',
                { kinds: asking.kinds.map(kindLabel).join(t('、')), time: backupTime(asking.at) },
              )
            : ''
        }
        confirmText={t('换回')}
        onConfirm={restore}
      />
    </>
  )
}
