import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { mountsContract as K } from '@shared/api-contract/mounts'
import { t } from '@shared/i18n'
import type { CompanionRow } from '@shared/mounts/companions'
import type { MountAgentRow } from '@shared/mounts/schema'
import { call } from '@/lib/api/call'
import { useQueuedResource } from '@/lib/api/use-queued-resource'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import type { PickExtra, PickRow } from '@/components/ui/pick-matrix'

/**
 * 「一起用的工具」（ADR 0115）：UEToVS、EmmyLua 这类自己带 MCP 服务的独立程序，列在挂载页它那一类的末尾。
 * 不是勾选：接上、撤掉都是当场改那个 Agent 的全局配置，和挂没挂载没关系，卸下挂载时也不跟着删
 */

type Agent = Pick<MountAgentRow, 'cli' | 'name'>
interface Ask {
  row: CompanionRow
  agent: Agent
}

/** 能不能替用户往这个 Agent 的配置里写 */
const writable = (row: CompanionRow, cli: string) => !!row.entry && (row.entry.clis?.includes(cli) ?? true)
const connected = (row: CompanionRow, cli: string) => !!row.on[cli] || !!row.match[cli]

export function useCompanions() {
  const { data, send } = useQueuedResource<{ list: CompanionRow[] }>(() => call(K.companions), { changed: 'mounts' })
  const [busy, setBusy] = useState('')
  const [ask, setAsk] = useState<Ask | null>(null)

  const set = async ({ row, agent }: Ask, on: boolean, force = false) => {
    setBusy(`${row.id}:${agent.cli}`)
    const done = await send(() => call(K.setCompanion, { body: { id: row.id, cli: agent.cli, on, force } }))
    setBusy('')
    if (!done) return
    const file = row.files[agent.cli]
    toast.success(
      on
        ? t('已接到 {name}（写在 {file}），新开的会话就能用', { name: agent.name, file })
        : t('已从 {name} 撤掉（{file}）', { name: agent.name, file }),
    )
  }
  const drop = (a: Ask) => (a.row.match[a.agent.cli] === 'more' ? setAsk(a) : void set(a, false))

  const slot = (row: CompanionRow, agent: Agent): ReactNode => {
    const { cli } = agent
    const spin = busy === `${row.id}:${cli}` && <Loader2 className="h-3 w-3 animate-spin" />
    if (connected(row, cli))
      return (
        <>
          <span className="text-footnote whitespace-nowrap text-success">{t('已接上')}</span>
          {writable(row, cli) && (row.match[cli] === 'same' || row.match[cli] === 'more') && (
            <Button
              variant="link"
              tone="muted"
              className="text-caption"
              disabled={!!busy}
              aria-label={t('把 {tool} 从 {name} 撤掉', { tool: row.name, name: agent.name })}
              onClick={() => drop({ row, agent })}
            >
              {spin}
              {t('撤掉')}
            </Button>
          )}
        </>
      )
    if (!writable(row, cli) || !row.installed)
      return <span className="text-footnote whitespace-nowrap text-subtle">{t('没接')}</span>
    return (
      <Button
        size="sm"
        variant="secondary"
        // 手机上这一列只有 56px 宽
        className="px-1.5 text-footnote sm:px-2.5 sm:text-body"
        disabled={!!busy}
        aria-label={t('把 {tool} 接到 {name}', { tool: row.name, name: agent.name })}
        title={t('往 {file} 里写一条', { file: row.files[cli] })}
        onClick={() => void set({ row, agent }, true)}
      >
        {spin}
        {t('接上')}
      </Button>
    )
  }

  const view = (row: CompanionRow, agents: Agent[], from: string | undefined): PickRow => {
    const warn = row.warn && agents.some((a) => connected(row, a.cli)) ? row.warn : undefined
    const names = (list: Agent[]) => list.map((a) => a.name).join(t('、'))
    const other = agents.filter((a) => row.match[a.cli] === 'other')
    // 插件写了 note 的多半已经说了去哪接，不再说一遍
    const watch = row.entry && !row.note ? agents.filter((a) => !writable(row, a.cli) && !connected(row, a.cli)) : []
    const lines = [
      row.note,
      other.length > 0 &&
        t('{names} 配置里同名的那一条是你自己配的，面板不动它：不要了就手动删', { names: names(other) }),
      watch.length > 0 && t('{names} 由它自己的安装器来接，这里只看接没接上', { names: names(watch) }),
    ].filter(Boolean)
    return {
      id: `companion:${row.id}`,
      name: row.name,
      tag: <Badge tone="accent">MCP</Badge>,
      extra: (
        <>
          {!row.installed && <Badge>{t('没装')}</Badge>}
          {row.from !== from && row.from !== row.name && <span className="text-caption text-subtle">{row.from}</span>}
          {row.url && (
            <a
              href={row.url}
              target="_blank"
              rel="noreferrer"
              className="text-footnote text-accent-text underline-offset-2 hover:underline"
            >
              {row.installed ? t('主页') : t('去安装')}
            </a>
          )}
        </>
      ),
      desc: row.desc,
      reason: (lines.length > 0 || warn) && (
        <span className="flex flex-col gap-0.5 whitespace-pre-line">
          {lines.map((x, i) => (
            <span key={i}>{x}</span>
          ))}
          {warn && <span className="text-warning">{warn}</span>}
        </span>
      ),
      cells: {},
      slots: Object.fromEntries(agents.map((a) => [a.cli, slot(row, a)])),
    }
  }

  /** 接在 category 这一类后面的那几行；from 是整类都来自的那个插件，不用每行再写。last 收下没有归属的 */
  const extraOf = (category: string, agents: Agent[], a: { from?: string; shown: string[] }): PickExtra | undefined => {
    const last = a.shown.at(-1) === category
    const rows = (data?.list ?? []).filter((r) => r.category === category || (last && !a.shown.includes(r.category)))
    if (!rows.length) return undefined
    return {
      title: t('一起用的工具'),
      desc: t(
        '另外装的程序，自己带 MCP 服务。接上是往那个 Agent 自己的配置里写一条，和上面勾没勾、挂没挂载没关系，卸下挂载时也不会删。',
      ),
      rows: rows.map((r) => view(r, agents, a.from)),
    }
  }
  /** 这一段里有没有要用户看一眼的：分类收着的时候也要看得出来 */
  const warned = (category: string, agents: Agent[]) =>
    (data?.list ?? []).some((r) => r.category === category && r.warn && agents.some((a) => connected(r, a.cli)))

  const dialog = (
    <ConfirmDialog
      open={!!ask}
      title={t('从 {name} 撤掉 {tool}？', { name: ask?.agent.name ?? '', tool: ask?.row.name ?? '' })}
      description={t(
        '{file} 里这一条多了几项你自己加的设置（例如给它的工具设过放行），会一起删掉。要留着就点取消，自己手动改。',
        { file: ask ? ask.row.files[ask.agent.cli] : '' },
      )}
      confirmText={t('一起删掉')}
      onConfirm={async () => {
        if (ask) await set(ask, false, true)
        setAsk(null)
      }}
      onOpenChange={(v) => !v && setAsk(null)}
    />
  )
  return { extraOf, warned, dialog }
}
