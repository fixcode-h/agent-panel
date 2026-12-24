import { useEffect, useState } from 'react'
import { ChevronRight, Link2, Loader2, RefreshCw, Unlink } from 'lucide-react'
import type { MountRow, MountStatus } from '@shared/mounts/schema'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { cliColor } from '@/lib/cli-style'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapse } from '@/components/ui/collapse'
import { ConfirmDialog } from '@/components/ui/dialog'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { Group } from '../parts'

const STATUS: Record<MountStatus, { tone: StatusTone; label: () => string; hint?: () => string }> = {
  unmounted: { tone: 'idle', label: () => t('没挂载') },
  mounted: { tone: 'ok', label: () => t('已挂载') },
  changed: {
    tone: 'wait',
    label: () => t('被改过'),
    hint: () => t('文件里面板的那一段和面板写的不一样，可能是你手改过。换成最新的或卸下之前会先问你。'),
  },
  missing: {
    tone: 'wait',
    label: () => t('那一段没了'),
    hint: () => t('面板记着挂载过，但文件里那一段已经不在了。可以重新挂载，或者卸下把记录清掉。'),
  },
  stale: {
    tone: 'wait',
    label: () => t('要更新'),
    hint: () => t('面板目录的位置变了，文件里那一段还指着旧位置。点「更新」换成最新的。'),
  },
}

/** 挂着、写得也对，但这个 Agent 的全局说明被别的文件顶替了：不能显示「已挂载」，它根本读不到 */
const viewOf = (row: MountRow): (typeof STATUS)[MountStatus] =>
  row.overriddenBy && row.status === 'mounted'
    ? { tone: 'err', label: () => t('没生效'), hint: () => overrideHint(row) }
    : STATUS[row.status]

const overrideHint = (row: MountRow) =>
  t('{name} 现在只读 {file}，读不到面板写的那一段。把那个文件的内容挪进 {doc} 再删掉它，新开的会话就能读到。', {
    name: row.name,
    file: row.overriddenBy ?? '',
    doc: row.file,
  })

type Ask = { row: MountRow; act: 'mount' | 'unmount' }

/** 每个 Agent 一行：挂没挂、写进哪个文件、将要写入的那一段 */
export function MountList() {
  const [rows, setRows] = useState<MountRow[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState<string[]>([])
  const [ask, setAsk] = useState<Ask | null>(null)
  const [askAll, setAskAll] = useState(false)

  useEffect(() => {
    api
      .mounts()
      .then((r) => setRows(r.rows))
      .catch((e) => setError((e as Error).message))
  }, [])

  if (error) return <p className="pt-4 text-body text-warning">{t('读取失败：{error}', { error })}</p>
  if (!rows) return <p className="pt-4 text-body text-subtle">{t('读取中…')}</p>

  const run = async (row: MountRow, act: Ask['act'], force = false) => {
    if (busy) return
    setBusy(row.cli)
    try {
      const r = act === 'mount' ? await api.mountAgent(row.cli, force) : await api.unmountAgent(row.cli, force)
      setRows(r.rows)
      toast.success(
        act === 'mount' ? t('已挂载到 {name}', { name: row.name }) : t('已从 {name} 卸下', { name: row.name }),
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  // 被手改过的那一段：动它之前先给用户看现在的样子
  const click = (row: MountRow, act: Ask['act']) => (row.status === 'changed' ? setAsk({ row, act }) : run(row, act))
  const mounted = rows.filter((r) => r.status !== 'unmounted')

  return (
    <Group
      title={t('挂载')}
      plain
      aside={mounted.length ? <span className="font-normal">{t('{n} 个已挂载', { n: mounted.length })}</span> : null}
    >
      <Card as="ul" className="flex flex-col divide-y overflow-hidden">
        {rows.map((row) => {
          const st = viewOf(row)
          const shown = open.includes(row.cli)
          return (
            <li key={row.cli} data-mount={row.cli} className="flex flex-col">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3">
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-label={t('看写进去的那一段：{name}', { name: row.name })}
                  onClick={() => setOpen(shown ? open.filter((x) => x !== row.cli) : [...open, row.cli])}
                  // 给个起步宽度：放不下时后面的说明和按钮换到下一行，不把名字压到叠在一起
                  className="flex min-w-0 flex-1 basis-44 items-center gap-2 text-left"
                >
                  <ChevronRight
                    className={cn('h-3.5 w-3.5 shrink-0 text-subtle transition-transform', shown && 'rotate-90')}
                  />
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(row.cli) }} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-prose font-medium">{row.name}</span>
                    <span className="truncate font-mono text-footnote text-subtle" title={row.file}>
                      {row.file}
                    </span>
                  </span>
                </button>
                {!row.installed && row.status === 'unmounted' && (
                  <span className="text-footnote text-subtle">{t('没找到它的配置目录，可能没装')}</span>
                )}
                <StatusPill tone={st.tone} title={st.hint?.()}>
                  {st.label()}
                </StatusPill>
                <span className="flex items-center gap-1.5">
                  {row.status === 'unmounted' ? (
                    <Button size="sm" disabled={!!busy} onClick={() => void run(row, 'mount')}>
                      {busy === row.cli ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Link2 className="h-3.5 w-3.5" />
                      )}
                      {t('挂载')}
                    </Button>
                  ) : (
                    <>
                      {row.status !== 'mounted' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!!busy}
                          onClick={() => void click(row, 'mount')}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {row.status === 'missing' ? t('重新挂载') : t('更新')}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void click(row, 'unmount')}>
                        {busy === row.cli ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Unlink className="h-3.5 w-3.5" />
                        )}
                        {t('卸下')}
                      </Button>
                    </>
                  )}
                </span>
              </div>
              <Collapse open={shown} className="flex flex-col gap-2 border-t bg-sel/40 px-4 py-3">
                <p className="text-footnote leading-relaxed text-subtle">
                  {row.style === 'import'
                    ? t('这个 Agent 的全局说明支持把别的文件并进来，写一行导入就行，每次启动都会读到。')
                    : t(
                        '这个 Agent 的全局说明不能并入别的文件，只能写一段话叫它先去读面板目录的 AGENTS.md，照不照做看模型。',
                      )}
                </p>
                {st.hint && <p className="text-footnote leading-relaxed text-warning">{st.hint()}</p>}
                {/* 还没挂时先说一声：现在挂上去也读不到 */}
                {row.overriddenBy && row.status !== 'mounted' && (
                  <p className="text-footnote leading-relaxed text-warning">{overrideHint(row)}</p>
                )}
                <Block title={row.status === 'unmounted' ? t('将写入的内容') : t('面板写的内容')} text={row.block} />
                {row.current && <Block title={t('文件里现在的内容')} text={row.current} />}
              </Collapse>
            </li>
          )
        })}
      </Card>
      {mounted.length > 0 && (
        <div className="flex items-center gap-3 pt-2.5 pl-1">
          <span className="text-footnote text-subtle">{t('卸载面板之前先全部卸下，别把指引留在 Agent 里。')}</span>
          <Button size="sm" variant="link" tone="muted" disabled={!!busy} onClick={() => setAskAll(true)}>
            {t('全部卸下')}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={!!ask}
        title={ask?.act === 'mount' ? t('换成面板最新的内容？') : t('卸下并删掉这一段？')}
        description={
          ask && (
            <span className="flex flex-col gap-2">
              <span>
                {t('{file} 里面板的那一段被改过，继续的话你改的内容会丢。块外面的内容不动。', { file: ask.row.file })}
              </span>
              {ask.row.current && <Block title={t('文件里现在的内容')} text={ask.row.current} />}
            </span>
          )
        }
        confirmText={ask?.act === 'mount' ? t('换成最新的') : t('卸下')}
        onConfirm={async () => {
          if (ask) await run(ask.row, ask.act, true)
          setAsk(null)
        }}
        onOpenChange={(v) => !v && setAsk(null)}
        resizeKey="mount-changed"
      />
      <ConfirmDialog
        open={askAll}
        title={t('全部卸下？')}
        description={t('把面板写进各个 Agent 全局说明里的那一段都删掉。被改过的不动，留给你逐个确认。')}
        confirmText={t('全部卸下')}
        onConfirm={async () => {
          try {
            setRows((await api.unmountAllAgents()).rows)
            toast.success(t('已全部卸下'))
          } catch (e) {
            toast.error((e as Error).message)
          }
          setAskAll(false)
        }}
        onOpenChange={setAskAll}
      />
    </Group>
  )
}

function Block({ title, text }: { title: string; text: string }) {
  return (
    <span className="flex flex-col gap-1">
      <span className="text-footnote font-medium text-subtle">{title}</span>
      <pre className="max-h-56 overflow-auto rounded-lg bg-card px-3 py-2 font-mono text-footnote leading-relaxed whitespace-pre-wrap">
        {text}
      </pre>
    </span>
  )
}
