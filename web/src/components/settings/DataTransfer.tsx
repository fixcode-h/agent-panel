import { useRef, useState } from 'react'
import { Download, Loader2, Upload } from 'lucide-react'
import { dataContract as D } from '@shared/api-contract/data'
import { DATA_KINDS, EXPORTABLE_KINDS, type DataKind, type ImportRecord } from '@shared/data'
import { formatBytes } from '@shared/memory'
import { pad2 } from '@shared/datetime'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast, toastError } from '@/lib/toast'
import { shortTime } from '@/components/layout/SidebarTasks'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/dialog'

/** 类别的显示名；备份是用户选的文件，里面可能有这一版不认识的类别，照原样显示 */
const label = (k: string) => DATA_KINDS.find((x) => x.id === k)?.label ?? k

/** 导出成一个文件下载下来；返回导出时没赶上、没放进备份的文件 */
async function download(kinds: DataKind[]): Promise<string[]> {
  const data = await api.exportData(kinds)
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' })
  const a = document.createElement('a')
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
  a.href = URL.createObjectURL(blob)
  a.download = `agent-panel-${t('数据')}-${stamp}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  return (data as { skipped?: string[] }).skipped ?? []
}

/** 设置 →「数据」→「迁移」：导出成一个文件、从文件导入，和导入时换下来的旧数据留在哪 */
export function DataTransfer({ bytes }: { bytes: (k: DataKind) => number | undefined }) {
  const [picked, setPicked] = useState<DataKind[]>(['config', 'projects', 'tasks'])
  const [importing, setImporting] = useState<{ name: string; data: any } | null>(null)
  const [busy, setBusy] = useState<'export' | 'import' | ''>('')
  /** 上一次导出、导入失败的原因：里面有「旧数据在哪、怎么办」，提示几秒就没了，在页面上留着 */
  const [failed, setFailed] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const imports = useResource(() => call(D.imports), { onError: toastError })

  const run = async (what: 'export' | 'import', fn: () => Promise<void>) => {
    setBusy(what)
    setFailed('')
    try {
      await fn()
    } catch (e) {
      setFailed((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const exportData = () =>
    run('export', async () => {
      const skipped = await download(picked)
      if (skipped.length)
        toast.warning(
          t('{n} 个文件导出时正在写入或刚被删除，没放进备份：{files}', {
            n: skipped.length,
            files: skipped.slice(0, 3).join('、'),
          }),
        )
    })

  const pickFile = async (f: File | undefined) => {
    if (!f) return
    setFailed('')
    try {
      const data = JSON.parse(await f.text())
      if (data?.app !== 'agent-panel' || !Array.isArray(data.kinds)) throw new Error(t('不是 Agent 面板导出的数据文件'))
      setImporting({ name: f.name, data })
    } catch (e) {
      toast.error(e instanceof SyntaxError ? t('文件不是有效的 JSON') : (e as Error).message)
    }
  }

  const importData = () =>
    run('import', async () => {
      try {
        const r = await api.importData(importing?.data)
        toast.success(t('已导入 {n} 个文件，正在刷新', { n: r.files }))
        setTimeout(() => location.reload(), 600)
      } catch (e) {
        // 没换回来的那种失败会多出一条记录，说明旧数据在哪
        await imports.reload()
        throw e
      } finally {
        setImporting(null)
      }
    })

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-body font-semibold">{t('迁移')}</h3>
      <p className="text-body leading-relaxed text-subtle">
        {t(
          '导出成一个文件，在另一台电脑的设置里导入。导入时，文件里包含的每类数据会整体替换掉这里现有的；换下来的旧数据留在数据目录里，只留最近 3 次的。',
        )}
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-2.5">
        {EXPORTABLE_KINDS.map((k) => {
          const n = bytes(k.id)
          return (
            <Checkbox
              key={k.id}
              checked={picked.includes(k.id)}
              onChange={(v) => setPicked((p) => (v ? [...p, k.id] : p.filter((x) => x !== k.id)))}
              label={`${k.label}${n === undefined ? '' : ` · ${formatBytes(n)}`}`}
            />
          )
        })}
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={exportData} disabled={!!busy || !picked.length}>
          {busy === 'export' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {t('导出数据')}
        </Button>
        <Button variant="secondary" onClick={() => file.current?.click()} disabled={!!busy}>
          {busy === 'import' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          {t('导入数据')}
        </Button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            void pickFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>
      {failed && <p className="text-body leading-relaxed break-words text-danger">{failed}</p>}
      <OldData items={imports.data?.items.filter((i) => i.state !== 'recovered') ?? []} />
      <ConfirmDialog
        open={!!importing}
        onOpenChange={(o) => !o && setImporting(null)}
        title={t('导入数据？')}
        description={
          importing
            ? t(
                '「{name}」包含：{kinds}。这些数据会整体替换成文件里的，现有的那份会留在数据目录的 backup 里，导入后页面会刷新。',
                { name: importing.name, kinds: (importing.data.kinds as string[]).map(label).join(t('、')) },
              )
            : ''
        }
        confirmText={t('导入')}
        onConfirm={importData}
      />
    </section>
  )
}

/** 每次导入前的旧数据留在哪个目录：要找回时退出面板，把里面的内容拷回数据目录 */
function OldData({ items }: { items: ImportRecord[] }) {
  if (!items.length) return null
  return (
    <div className="flex flex-col gap-2">
      <p className="text-body leading-relaxed text-subtle">
        {t('导入前的旧数据留在这里。要换回去时先退出面板，把里面的内容拷回数据目录；不需要了可以直接删掉。')}
      </p>
      <Card className="overflow-hidden">
        {items.map((i) => (
          <div key={i.dir} className="flex flex-col gap-0.5 border-b px-3.5 py-2.5 last:border-b-0">
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-body">{i.kinds.map(label).join(t('、'))}</span>
              <span className="shrink-0 text-xs text-subtle">{shortTime(i.at)}</span>
            </span>
            <span className="font-mono text-footnote break-all text-muted">{i.dir}</span>
            {i.state === 'stuck' && (
              <span className="text-footnote text-warning">
                {t('这次导入没做完，原来的数据还没换回来，重启面板会再试一次：{error}', { error: i.error ?? '' })}
              </span>
            )}
          </div>
        ))}
      </Card>
    </div>
  )
}
