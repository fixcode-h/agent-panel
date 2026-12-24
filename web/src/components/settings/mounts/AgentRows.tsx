import { useState } from 'react'
import { ChevronRight, CircleAlert, Link2, Loader2, RefreshCw, Unlink } from 'lucide-react'
import type { MountItem } from '@shared/mounts/items'
import type { MountAgentRow } from '@shared/mounts/schema'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { cliColor } from '@/lib/cli-style'
import type { Mounts } from '@/lib/mounts/use-mounts'
import { canRewrite, countsOf, writesByFile } from '@/lib/mounts/view'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapse } from '@/components/ui/collapse'
import { ConfirmDialog } from '@/components/ui/dialog'
import { StatusPill } from '@/components/ui/status-pill'
import { Group } from '../parts'
import { AutostartSwitch } from './AutostartSwitch'
import { Conflicts, MountDialog, needsAsking, type MountAct } from './MountDialog'
import { WRITE_KIND, problemText, statusLook } from './mount-text'

/** 「挂到哪」：每个 Agent 一行，展开看写了哪几处、哪里有问题 */
export function AgentRows({ mounts }: { mounts: Mounts }) {
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState<string[]>([])
  const [ask, setAsk] = useState<{ cli: string; act: MountAct } | null>(null)
  const [askAll, setAskAll] = useState(false)
  const st = mounts.state
  if (!st) return null

  const run = async (
    row: MountAgentRow,
    act: MountAct,
    more: { force: boolean; picks?: Record<string, boolean> } = { force: false },
  ) => {
    setBusy(row.cli)
    const ok = !!(act === 'mount'
      ? await mounts.mount({ cli: row.cli, ...more })
      : await mounts.unmount(row.cli, more.force))
    setBusy('')
    if (ok)
      toast.success(
        act === 'mount'
          ? t('已挂载到 {name}，新开的会话就能用', { name: row.name })
          : t('已从 {name} 卸下', { name: row.name }),
      )
    return ok
  }
  const click = (row: MountAgentRow, act: MountAct) =>
    needsAsking(row, act) ? setAsk({ cli: row.cli, act }) : void run(row, act)
  const mounted = st.agents.filter((r) => r.status !== 'unmounted')
  const asked = ask && st.agents.find((r) => r.cli === ask.cli)

  return (
    <Group
      title={t('挂到哪')}
      plain
      aside={mounted.length ? <span className="font-normal">{t('{n} 个已挂载', { n: mounted.length })}</span> : null}
    >
      <Card className="flex flex-col divide-y overflow-hidden">
        <ul className="flex flex-col divide-y">
          {st.agents.map((row) => (
            <AgentRow
              key={row.cli}
              row={row}
              items={st.items}
              open={open.includes(row.cli)}
              busy={busy}
              onToggle={() => setOpen((o) => (o.includes(row.cli) ? o.filter((x) => x !== row.cli) : [...o, row.cli]))}
              onAct={(act) => click(row, act)}
            />
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 bg-sel/40 px-4 py-2.5 text-footnote leading-relaxed text-subtle">
          <p className="min-w-0 flex-1 basis-64">
            {t('约定和技能是文件，面板没开也能用；标着「要开面板」的工具，面板开着才有用。')}
          </p>
          <AutostartSwitch />
        </div>
      </Card>
      {mounted.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2.5 pl-1 text-footnote">
          <span className="text-subtle">{t('卸载面板之前先全部卸下，别把入口留在 Agent 里。')}</span>
          <Button size="sm" variant="link" tone="muted" disabled={!!busy} onClick={() => setAskAll(true)}>
            {t('全部卸下')}
          </Button>
        </div>
      )}
      {ask && asked && (
        <MountDialog
          row={asked}
          act={ask.act}
          items={st.items}
          onConfirm={(a) => run(asked, ask.act, a)}
          onClose={() => setAsk(null)}
        />
      )}
      <ConfirmDialog
        open={askAll}
        title={t('全部卸下？')}
        description={t('面板写进各个 Agent 配置里的都撤掉，它们的文件恢复成原来的样子。被改过的不动，留给你逐个确认。')}
        confirmText={t('全部卸下')}
        onConfirm={async () => {
          const done = await mounts.unmountAll()
          setAskAll(false)
          if (!done) return
          // 被改过的那几处故意留着：不能说成都卸了，用户照着去删面板文件夹，那边就留下一个指空的入口
          const left = done.agents.filter((a) => a.status !== 'unmounted').map((a) => a.name)
          if (left.length)
            toast.warning(
              t('{names} 里有被改过的，先留着没动。看过以后在它那一行点「卸下」。', { names: left.join(t('、')) }),
            )
          else toast.success(t('已全部卸下'))
        }}
        onOpenChange={setAskAll}
      />
    </Group>
  )
}

/** 名字下面那一句：挂着（或挂上去会带）什么 */
function summary(row: MountAgentRow, items: readonly MountItem[]): string {
  if (!row.installed && row.status === 'unmounted') return t('没找到它的配置目录，可能没装')
  if (!row.native) return t('只能写一段文字，叫它自己来读约定和技能')
  // 旧挂法带不过去勾选的那些，照下面的勾选数会以为技能已经在它那里了
  if (row.status === 'legacy') return t('只写了一段文字，叫它自己去翻技能目录')
  const n = countsOf(items, row)
  const what =
    [
      n.skills ? t('{n} 个技能', { n: n.skills }) : '',
      n.tools ? t('{n} 组工具', { n: n.tools }) : '',
      n.hooks ? t('{n} 个钩子', { n: n.hooks }) : '',
    ]
      .filter(Boolean)
      .join(' · ') || (n.rules ? t('只有通用约定') : t('下面还什么都没勾'))
  return row.status === 'unmounted' ? t('挂上去会带：{what}', { what }) : what
}

function AgentRow({
  row,
  items,
  open,
  busy,
  onToggle,
  onAct,
}: {
  row: MountAgentRow
  items: readonly MountItem[]
  open: boolean
  busy: string
  onToggle: () => void
  onAct: (act: MountAct) => void
}) {
  const look = statusLook(row)
  const spin = busy === row.cli
  return (
    <li data-mount={row.cli} data-status={row.status} className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('看写进去的内容：{name}', { name: row.name })}
          onClick={onToggle}
          // 给个起步宽度：放不下时状态和按钮换到下一行，不把名字压到叠在一起
          className="flex min-w-0 flex-1 basis-52 cursor-pointer items-center gap-2 text-left"
        >
          <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-subtle transition-transform', open && 'rotate-90')} />
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(row.cli) }} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-prose font-medium">{row.name}</span>
            <span className="text-footnote text-subtle">{summary(row, items)}</span>
          </span>
        </button>
        <span className="ml-auto flex items-center gap-2">
          <StatusPill tone={look.tone}>{look.label}</StatusPill>
          {row.status === 'unmounted' ? (
            // 可能没装的不抢眼：一排都是主按钮看不出该点哪个
            <Button
              size="sm"
              variant={row.installed ? 'primary' : 'secondary'}
              disabled={!!busy}
              onClick={() => onAct('mount')}
            >
              {spin ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
              {t('挂载')}
            </Button>
          ) : (
            <>
              {(row.status === 'legacy' || canRewrite(row)) && (
                <Button
                  size="sm"
                  variant={row.status === 'legacy' ? 'primary' : 'secondary'}
                  disabled={!!busy}
                  onClick={() => onAct('mount')}
                >
                  {spin ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {row.status === 'legacy' ? t('换成新的') : t('重新写')}
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onAct('unmount')}>
                {spin ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlink className="h-3.5 w-3.5" />}
                {t('卸下')}
              </Button>
            </>
          )}
        </span>
      </div>
      {/* 有问题的不用展开就看得到原因：胶囊上只有两三个字 */}
      {row.problems.length > 0 && (
        <ul className="flex flex-col gap-1.5 px-4 pb-3 pl-10">
          {row.problems.map((p, i) => (
            <li key={i} className="flex items-start gap-1.5 text-footnote leading-relaxed text-warning">
              <CircleAlert className="mt-1 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                {problemText(p, row.name)}
                {p.detail && <span className="block font-mono text-caption break-all text-subtle">{p.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Collapse open={open} className="flex flex-col gap-3 border-t bg-sel/40 px-4 py-3">
        <RowDetail row={row} />
      </Collapse>
    </li>
  )
}

/** 展开的内容：写在哪几个文件、每一处写了什么；旧挂法和只能写文字的说清楚差别 */
function RowDetail({ row }: { row: MountAgentRow }) {
  const files = writesByFile(row.writes)
  return (
    <>
      {!row.native && (
        <p className="text-footnote leading-relaxed text-subtle">
          {t(
            '这个 Agent 没有能指到面板的入口，只能在它的全局说明里写一段，叫它先去读面板的约定和技能目录，照不照做看模型；下面「挂什么」里的勾选对它不起作用。',
          )}
        </p>
      )}
      {row.status === 'legacy' && (
        <p className="text-footnote leading-relaxed text-subtle">
          {t(
            '现在还是旧挂法：只写了一段文字，叫它自己去翻技能目录，没有工具。换成新的以后，技能和工具直接出现在它自己的清单里。',
          )}
        </p>
      )}
      <div className="flex flex-col gap-2.5">
        <span className="text-footnote font-medium text-subtle">
          {row.status === 'unmounted' ? t('挂载时会写这几处') : t('写了这几处')}
          {row.at && row.status !== 'unmounted' && (
            <span className="font-normal"> · {new Date(row.at).toLocaleString()}</span>
          )}
        </span>
        {files.map((f) => (
          <div key={f.file} data-mount-file={f.file} className="flex flex-col gap-1">
            <span className="font-mono text-footnote break-all">{f.file}</span>
            <div data-surface="" className="flex flex-col divide-y rounded-lg bg-card">
              {f.writes.map((w, i) => (
                <div key={i} className="flex flex-col gap-1 px-3 py-2">
                  <span className="text-caption text-subtle">{WRITE_KIND[w.kind]()}</span>
                  <pre className="max-h-56 overflow-auto font-mono text-footnote leading-relaxed break-all whitespace-pre-wrap">
                    {w.text}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        ))}
        {!files.length && <span className="text-footnote text-subtle">{t('没有要写的')}</span>}
      </div>
      {row.conflicts.length > 0 && <Conflicts row={row} />}
      <p className="text-footnote leading-relaxed text-subtle">
        {t('只加这几处，你原来的内容不动；卸下时按记录撤掉，文件恢复成原来的样子。')}
      </p>
    </>
  )
}
