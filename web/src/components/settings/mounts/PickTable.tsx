import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { FolderInput, MoreHorizontal, RotateCcw } from 'lucide-react'
import { ALL_AGENTS } from '@shared/commands'
import { MINE, MOUNT_CATEGORIES } from '@shared/mounts/categories'
import type { MountItem } from '@shared/mounts/items'
import { categoryState } from '@shared/mounts/picks'
import type { MountAgentRow, MountsState } from '@shared/mounts/schema'
import { t } from '@shared/i18n'
import { cliColor } from '@/lib/cli-style'
import type { Mounts } from '@/lib/mounts/use-mounts'
import { clearMountFocus, mountFocus } from '@/lib/mounts/open'
import { blockedFor, factsFor, groupsOf, recommendedFor, type CellBlocked } from '@/lib/mounts/view'
import { useNav } from '@/lib/data'
import { BUNDLED_COPY } from '@/lib/use-bundled-skills'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { IconButton } from '@/components/ui/icon-button'
import { openMenu, openMenuAt, type MenuItem } from '@/components/ui/item-menu'
import { PickMatrix, type PickCell, type PickGroup, type PickRow } from '@/components/ui/pick-matrix'
import { Group } from '../parts'
import { revealSetting } from '../section-nav'
import { useCompanions } from './Companions'
import { KIND, blockedText } from './mount-text'
import { GuideJump } from './ProjectGuide'

/** 一列要用的东西，每一格都要查：先算好 */
interface Col {
  row: MountAgentRow
  checked: ReadonlySet<string>
  blocked: Map<string, CellBlocked>
}

/**
 * 「挂什么」：一行一个分类、每个能指过来的 Agent 一列。勾选不等挂载，没挂的先记着，挂上去时按它来
 */
export function PickTable({ mounts }: { mounts: Mounts }) {
  const { closeSettings, go } = useNav()
  const st = mounts.state
  const fresh = useFresh(mounts)
  const tools = useCompanions()
  // 从别的页（插件页、MCP 页）带着一条跳过来：展开它所在的分类，滚过去闪一下
  const [focus] = useState(mountFocus)
  const ready = !!st
  useEffect(() => {
    if (!ready || !focus) return
    clearMountFocus()
    revealSetting([`[data-pick-row="${CSS.escape(focus)}"]`])
  }, [ready, focus])
  if (!st) return null
  const focused = st.items.find((it) => it.id === focus)?.category
  const agents = st.agents.filter((a) => a.native)
  if (!agents.length) return null
  const cols: Col[] = agents.map((row) => ({
    row,
    checked: new Set(row.checked),
    blocked: blockedFor(st.items, row),
  }))
  const same = (c: Col) => {
    const want = recommendedFor(st.items, c.row)
    return want.size === c.checked.size && [...want].every((id) => c.checked.has(id))
  }
  const openSkill = (it: MountItem) => {
    closeSettings()
    go({ page: 'library', id: it.name, sub: it.source === 'mine' ? ALL_AGENTS : BUNDLED_COPY })
  }

  const groups = groupsOf(st.items)
  const shown = groups.map((g) => g.category.id)

  return (
    <Group title={t('挂什么')} plain>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-2.5 pl-1">
        <p className="min-w-0 flex-1 basis-64 text-footnote leading-relaxed text-subtle">
          {t('勾一个分类就是整组一起挂，技能要用的工具会跟着勾上。改了马上换好，新开的会话就按新的来。')}
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={cols.every(same)}
          title={cols.every(same) ? t('现在就是推荐的那一套') : undefined}
          onClick={mounts.reset}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('恢复推荐')}
        </Button>
      </div>
      <PickMatrix
        label={t('挂什么')}
        head={t('能力')}
        defaultOpen={focused ? [focused] : ['common']}
        columns={cols.map((c) => ({
          id: c.row.cli,
          label: c.row.name,
          color: cliColor(c.row.cli),
          // 旧挂法只有一段文字，勾选要换成新的以后才算数
          note: c.row.status === 'unmounted' ? t('没挂载') : c.row.status === 'legacy' ? t('旧挂法') : undefined,
        }))}
        groups={groups.map((g) => {
          const v = groupView(g.category, g.items, cols, fresh, st, mounts, openSkill)
          const more = tools.extraOf(g.category.id, agents, { from: fromOf(g.items), shown })
          const extra = tools.warned(g.category.id, agents) && <Badge tone="warning">{t('有提醒')}</Badge>
          return {
            ...v,
            more,
            extra: (
              <>
                {v.extra}
                {extra}
              </>
            ),
          }
        })}
        onPick={(cli, ids, on) => mounts.pick(cli, Object.fromEntries(ids.map((id) => [id, on])))}
      />
      <GuideJump />
      {tools.dialog}
    </Group>
  )
}

/**
 * 挂着的时候新冒出来的条目：这次打开期间一直标着「新」，离开这一页才记成看过。
 * 一打开就记的话，标记跟着服务端返回的新状态马上消失，等于没标
 */
function useFresh(mounts: Mounts): ReadonlySet<string> {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  const rows = mounts.state?.agents.filter((a) => a.fresh.length)
  const now = rows?.flatMap((a) => a.fresh).filter((id) => !seen.has(id)) ?? []
  // 渲染时直接并进来：只在真有新的时改，改完 now 就空了，不会循环
  if (now.length) setSeen(new Set([...seen, ...now]))
  const leave = useRef<() => void>(() => undefined)
  leave.current = () => rows?.forEach((a) => mounts.markSeen(a.cli))
  useEffect(() => () => leave.current(), [])
  return seen
}

type Category = (typeof MOUNT_CATEGORIES)[number]

/** 整组来自同一个插件时是它的名字：在分类上写一次，不用每行都写 */
const fromOf = (items: MountItem[]) =>
  items.every((it) => it.source === 'plugin' && it.from === items[0].from) ? items[0].from : undefined

function groupView(
  category: Category,
  items: MountItem[],
  cols: Col[],
  fresh: ReadonlySet<string>,
  st: MountsState,
  mounts: Mounts,
  openSkill: (it: MountItem) => void,
): PickGroup {
  const news = items.filter((it) => fresh.has(it.id)).length
  const from = fromOf(items)
  const later = items.every((it) => it.blocked) && items.some((it) => it.blocked === 'later')
  return {
    id: category.id,
    name: category.label(),
    count: t('{n} 项', { n: items.length }),
    desc: category.desc(),
    extra: (
      <>
        {from && <Badge>{t('插件「{name}」', { name: from })}</Badge>}
        {later && <Badge>{t('还没开放')}</Badge>}
        {news > 0 && <Badge tone="success">{t('{n} 个新的', { n: news })}</Badge>}
      </>
    ),
    cells: Object.fromEntries(
      cols.map((c) => {
        const state = categoryState(items, c.checked, factsFor(st.items, c.row))
        return [
          c.row.cli,
          state ? { state } : ({ state: 'none', disabled: true, title: t('这一组现在都用不了') } satisfies PickCell),
        ]
      }),
    ),
    rows: items.map((it) => rowView(it, cols, { fresh, from, st, mounts, openSkill })),
  }
}

function rowView(
  it: MountItem,
  cols: Col[],
  a: {
    fresh: ReadonlySet<string>
    from?: string
    st: MountsState
    mounts: Mounts
    openSkill: (it: MountItem) => void
  },
): PickRow {
  const kind = KIND[it.kind]
  const needs = it.requires.map((id) => a.st.items.find((x) => x.id === id)?.name ?? '').filter(Boolean)
  const why = (c: Col) => {
    const code = c.blocked.get(it.id)
    return code && blockedText(code, { agent: c.row.name, needs: needs.join(t('、')) })
  }
  const reasons = cols.map(why)
  const dead = reasons.every(Boolean)
  // 所有列的原因一样时只写一遍；只有部分列勾不了时写明是哪一个 Agent
  const shared = new Set(reasons).size === 1
  const reason = shared
    ? reasons[0]
    : cols
        .map((c, i) => {
          const text = reasons[i]
          return text && (text.includes(c.row.name) ? text : `${c.row.name}：${text}`)
        })
        .filter(Boolean)
        .join(t('；'))
  // 它自己就会的不默认勾，不说明的话看着像漏勾了
  const native = cols.filter((c) => it.unlessNative && c.row.caps.includes(it.unlessNative) && !c.checked.has(it.id))
  const menu = moveMenu(it, a.st, a.mounts)
  return {
    id: it.id,
    name: it.name,
    mono: it.kind === 'skill' || it.kind === 'mcp',
    title:
      it.kind === 'skill' ? (
        <button
          type="button"
          title={t('打开这个技能')}
          onClick={() => a.openSkill(it)}
          className="cursor-pointer text-left underline-offset-2 hover:underline"
        >
          {it.name}
        </button>
      ) : undefined,
    tag: <Badge tone={kind.tone}>{kind.label()}</Badge>,
    extra: (
      <>
        {a.fresh.has(it.id) && <Badge tone="success">{t('新')}</Badge>}
        {it.needsPanel && <Badge>{t('要开面板')}</Badge>}
        {it.from && !a.from && it.from !== it.name && <span className="text-caption text-subtle">{it.from}</span>}
        {!!it.tools?.length && (
          <HelpTip>
            <span className="flex flex-col gap-1">
              {t('{n} 个工具', { n: it.tools.length })}
              <span className="font-mono text-caption break-all">{it.tools.join(t('、'))}</span>
            </span>
          </HelpTip>
        )}
      </>
    ),
    desc: [it.desc, ...native.map((c) => t('{name} 自己就会，默认不勾', { name: c.row.name }))]
      .filter(Boolean)
      .join(' · '),
    reason,
    muted: dead,
    ...(menu && {
      action: (
        <IconButton
          icon={MoreHorizontal}
          size="xs"
          label={t('更多')}
          onClick={(e: MouseEvent<HTMLButtonElement>) => openMenuAt(e.currentTarget, menu)}
        />
      ),
      onContextMenu: (e: MouseEvent) => openMenu(e, menu),
    }),
    cells: Object.fromEntries(
      cols.map((c, i) => [
        c.row.cli,
        {
          state: c.checked.has(it.id) ? 'all' : 'none',
          disabled: !!reasons[i],
          title: reasons[i],
        } satisfies PickCell,
      ]),
    ),
  }
}

/** 「我的」里的条目（包括已经挪走的）能换分类：自带和插件的由它们自己定，不给挪 */
function moveMenu(it: MountItem, st: MountsState, mounts: Mounts): MenuItem[] | undefined {
  const moved = it.id in st.categoryOf
  if (it.source !== 'mine' && it.category !== MINE && !moved) return undefined
  return [
    {
      label: t('挪到分类'),
      icon: FolderInput,
      sub: MOUNT_CATEGORIES.map((c) => ({
        label: c.label(),
        checked: c.id === it.category,
        onClick: () => c.id !== it.category && void mounts.move(it.id, c.id),
      })),
    },
    ...(moved ? [{ label: t('放回原来的分类'), icon: RotateCcw, onClick: () => void mounts.move(it.id, null) }] : []),
  ]
}
