import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { GlobalLesson, ProjectLesson } from '@shared/schema'
import { DEFAULT_TAB, inTab, lessonHaystack, lessonTabs, queryMatcher, tagCounts } from '@shared/lessons'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { ChipGroup } from '@/components/ui/chip-group'
import { Input } from '@/components/ui/input'

/*
 * 教训列表共用的「搜索 + 按标签分页 + 分批显示」：项目教训（项目设置、侧栏「知识」整页）和设置里的全局教训用同一套，
 * 两处的搜索框、标签页签、空提示长得一样、行为一样，不各写一份
 */

type AnyLesson = ProjectLesson | GlobalLesson

/** 列表一次画多少条：上万条一次全画出来要好几秒，搜索框也会一个字卡一秒 */
export const LESSON_PAGE = 100

export function useLessonList<L extends AnyLesson>(
  lessons: L[],
  {
    initialOpen,
    order,
  }: {
    /** 打开时展开的那条：它所在的标签页签一开始就选中 */
    initialOpen?: string
    /** 当前页签里的排序（项目教训按「很久没用上」排时传） */
    order?: (list: L[]) => L[]
  } = {},
) {
  const [q, setQ] = useState('')
  // 当前页签：DEFAULT_TAB 是「默认」，放一个标签都没有的教训；任何时候都有一个页签选中。
  // null 表示用户还没点过：默认页签是空的（全都带标签）时先停在第一个有内容的页签，不让人一进来看到空列表
  const [tab, setTab] = useState<string | null>(
    () => lessons.find((l) => l.id === initialOpen)?.tags[0] ?? (initialOpen ? DEFAULT_TAB : null),
  )
  const [limit, setLimit] = useState(LESSON_PAGE)
  // 新加的那条直接展开，其余默认收起：条目多了一屏也看得过来
  const [open, setOpen] = useState<string>(initialOpen ?? '')
  // 搜索按延后的值算：输入框先跟手，过滤和重画排在后面
  const query = useDeferredValue(q.trim())
  // 小写的全文按条目缓存：改了哪条才重算哪条，搜索时不用每个字都把上万条重新拼一遍
  const hay = useMemo(() => {
    const m = new WeakMap<AnyLesson, string>()
    return (l: AnyLesson) => {
      let h = m.get(l)
      if (h === undefined) m.set(l, (h = lessonHaystack(l)))
      return h
    }
  }, [])
  const tags = useMemo(() => tagCounts(lessons), [lessons])
  // 先按搜索词筛，页签上的数字跟着变：在一个页签里搜不到时，看数字就知道该去哪个页签找
  const matched = useMemo(() => {
    const match = queryMatcher(query)
    return query ? lessons.filter((l) => match(hay(l))) : lessons
  }, [lessons, query, hay])
  const tabs = useMemo(() => lessonTabs(matched, tags), [matched, tags])
  // 选中的标签被删光了（改了标签、删了条目）就回到「默认」，保证总有一个页签选中
  const current =
    tab === null
      ? (tabs.find(([, n]) => n > 0)?.[0] ?? DEFAULT_TAB)
      : tab === DEFAULT_TAB || tags.some(([x]) => x === tab)
        ? tab
        : DEFAULT_TAB
  const filtered = useMemo(() => {
    const inCur = matched.filter((l) => inTab(l, current))
    return order ? order(inCur) : inCur
  }, [matched, current, order])
  // 正在展开的那条（点进来的、刚加的、刚改了标签的）不在这一页或这个页签里也要画出来，免得改着改着不见了
  const shown = useMemo(() => {
    const page = filtered.slice(0, limit)
    const extra = open && !page.some((l) => l.id === open) ? lessons.find((l) => l.id === open) : undefined
    return extra ? [extra, ...page] : page
  }, [filtered, limit, open, lessons])
  // 换了搜索词或页签从头显示
  useEffect(() => setLimit(LESSON_PAGE), [query, current])
  /** 在当前标签页签里新加一条：带上这个标签、展开它、清掉搜索词，加完还留在这个页签里 */
  const added = (l: L) => {
    setOpen(l.id)
    setQ('')
  }
  // 加了一条以后停在当前页签（不再自动换）
  const newTags = (): string[] => {
    setTab(current)
    return current === DEFAULT_TAB ? [] : [current]
  }
  return {
    q,
    setQ,
    query,
    tags,
    tabs,
    current,
    setTab,
    filtered,
    shown,
    limit,
    more: () => setLimit((n) => n + LESSON_PAGE),
    open,
    setOpen,
    added,
    newTags,
  }
}

export type LessonList = ReturnType<typeof useLessonList>

/** 搜索框一行：右边放这个列表自己的按钮（加一条、AI 评审……） */
export function LessonSearchRow({ list, children }: { list: Pick<LessonList, 'q' | 'setQ'>; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[12rem] flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
        <Input
          className="h-8 pl-8 text-xs"
          value={list.q}
          onChange={(e) => list.setQ(e.target.value)}
          placeholder={t('搜索规则、起因、文件或标签')}
          aria-label={t('搜索教训')}
        />
      </div>
      {children}
    </div>
  )
}

/** 按标签分页的一排块；右边可以放排序之类的 */
export function LessonTagChips({
  list,
  trailing,
}: {
  list: Pick<LessonList, 'tabs' | 'current' | 'setTab'>
  trailing?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {/* 单选：再点一次选中的那块不取消，总要有一个标签页选中 */}
      <ChipGroup
        label={t('按标签分页')}
        size="sm"
        value={list.current}
        onChange={list.setTab}
        options={list.tabs.map(([x, n]) => ({ id: x, label: x === DEFAULT_TAB ? t('默认') : x, trailing: n }))}
      />
      {trailing}
    </div>
  )
}

/** 有教训、但这个页签里一条都没有时的一行提示 */
export function LessonTabEmpty({ list }: { list: Pick<LessonList, 'query' | 'current'> }) {
  return (
    <p className="px-1 text-xs text-subtle">
      {list.query
        ? t('这个页签里没有匹配的教训')
        : list.current === DEFAULT_TAB
          ? t('没有不带标签的教训，带标签的在各自的页签里')
          : t('这个页签里没有教训')}
    </p>
  )
}

/** 列表底下「再显示 N 条」 */
export function LessonMore({ list }: { list: Pick<LessonList, 'filtered' | 'limit' | 'more'> }) {
  const left = list.filtered.length - list.limit
  if (left <= 0) return null
  return (
    <Button size="sm" variant="ghost" className="self-center" onClick={list.more}>
      {t('再显示 {n} 条（还有 {left} 条）', { n: Math.min(LESSON_PAGE, left), left })}
    </Button>
  )
}
