import { useCallback, useEffect, useMemo, useState } from 'react'
import { BookOpen, ChevronRight, Hammer, Loader2, SquareSlash, Terminal } from 'lucide-react'
import type { SlashCommand } from '@shared/schema'
import { getCli } from '@shared/clis'
import { api } from '@/lib/api'
import { local } from '@/lib/prefs'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { chipMarker, commandChip, type ChipKind } from '@shared/composer'
import { builtinCommands } from '@shared/commands'
import { customToolsContract } from '@shared/api-contract/custom-tools'
import { TOOL_COMMAND_PREFIX, usable } from '@shared/custom-tools/text'
import { call } from '@/lib/api/call'
import type { RichInputHandle } from './RichInput'
import { useMenuBox } from './useMenuBox'
import { ComposerPopover } from '@/components/ui/composer-popover'
import { noteUsed, recentNames, slashRows, type SlashItem as Item, type SlashUsed } from './slash-groups'

/** 面板自己执行的命令：不发给 CLI，直接调对应的操作 */
export type SlashAction = 'compact' | 'review'

/**
 * 输入框里能用的命令集合：
 * task：已有的对话（能压缩、审查）；new：新建对话（还没有会话，只有发给 CLI 的命令）；skills：只列 CLI 的命令和 Skill（UI 设计）
 */
export type SlashScope = 'task' | 'new' | 'skills'

/** 近期用过的内置命令记在本机（lib/prefs/builtin.ts 登记过） */
const USED_KEY = 'slash-used'
const readUsed = () => local.json<SlashUsed | null>(USED_KEY, null) ?? {}

/** 光标前面正在敲的「/命令」：在文字里的起点和已经敲进去的内容 */
function slashQuery(text: string, caret: number) {
  const start = text.lastIndexOf('/', caret - 1)
  if (start < 0) return null
  const q = text.slice(start + 1, caret)
  if (/[\s/]/.test(q)) return null
  // 「/」前面得是空白或者开头，不然讲「3/4」的时候也会弹菜单
  if (start > 0 && !/\s/.test(text[start - 1])) return null
  return { start, q }
}

/**
 * 内置命令（shared/commands.ts）：压缩、审查由面板执行；其余的每个 CLI 都能用——CLI 自己有同名命令的（例如
 * Claude Code 的 init）原样发过去，没有的由面板展开成要求
 */
function builtins(scope: SlashScope): Item[] {
  if (scope === 'skills') return []
  return builtinCommands()
    .filter((x) => scope === 'task' || !x.action)
    .map((x) => ({
      name: x.name,
      description: x.description,
      hint: x.hint,
      group: 'builtin',
      action: x.action,
      panel: x.panel,
    }))
}

// CLI 的命令和 Skill 读一次要起进程（Codex），同一个 CLI 和项目一分钟内用缓存
const cache = new Map<string, { at: number; list: Promise<SlashCommand[]> }>()
function loadCommands(cli: string, projectId: string) {
  const key = `${cli}\n${projectId}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.list
  const list = api.cliCommands(cli, projectId)
  cache.set(key, { at: Date.now(), list })
  list.catch(() => cache.delete(key))
  return list
}

// 自建工具（ADR 0082）：同一个项目一分钟内用缓存，和 CLI 命令一样只在开始输入「/」时读
// 模块状态：按项目缓存的读取结果（Promise），过期或失败时删掉重读
const toolCache = new Map<string, { at: number; list: Promise<Item[]> }>()
function loadTools(projectId: string) {
  const hit = toolCache.get(projectId)
  if (hit && Date.now() - hit.at < 60_000) return hit.list
  const list = call(customToolsContract.list, { query: projectId ? { projectId } : {} }).then((r) =>
    usable(r.entries).map((e): Item => ({
      name: `${TOOL_COMMAND_PREFIX}${e.tool!.id}`,
      description: `${e.tool!.name} · ${e.tool!.useWhen || e.tool!.summary}`,
      group: 'tool',
    })),
  )
  toolCache.set(projectId, { at: Date.now(), list })
  list.catch(() => toolCache.delete(projectId))
  return list
}

/**
 * 输入「/」弹出命令菜单：内置命令（分常用和更多，见 slash-groups.ts）、CLI 自己带的命令、Skill，随选的 CLI 变化。
 * 选中后在光标处插入一张行内卡片（面板执行的命令直接执行），发送时由 forSend 把「/名字」提到要求
 * 最前面，再由服务端按 CLI 展开。
 */
export function useSlashMenu({
  cli,
  projectId = '',
  scope,
  setText,
  editor,
  onAction,
}: {
  /** 为空时没有菜单（例如按工作流执行时不知道是哪个 CLI） */
  cli: string
  projectId?: string
  scope: SlashScope
  setText: (v: string) => void
  /** 输入框：菜单按光标前面的「/命令」开，选中后把卡片插到光标处 */
  editor: React.RefObject<RichInputHandle | null>
  onAction?: (a: SlashAction, arg: string) => void
}) {
  const [query, setQuery] = useState<string | null>(null)
  const [cmds, setCmds] = useState<SlashCommand[] | null>(null)
  const [tools, setTools] = useState<Item[]>([])
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState(false)
  // 「更多」展开着没有：只管这一次打开，关掉菜单就收回去
  const [expanded, setExpanded] = useState(false)

  /** 光标前面正在敲「/命令」时才是在输命令 */
  const sync = useCallback(() => {
    const el = editor.current
    if (!el) return
    const q = slashQuery(el.text(), el.caret())
    setQuery(q ? q.q : null)
    if (!q) setClosed(false)
  }, [editor])

  useEffect(() => {
    setCmds(null)
    if (!cli || query === null) return
    let off = false
    loadCommands(cli, projectId)
      .then((l) => !off && setCmds(l))
      .catch(() => !off && setCmds([]))
    // 读不到自建工具不影响别的命令，菜单里只是没有这一组
    if (scope !== 'skills')
      loadTools(projectId)
        .then((l) => !off && setTools(l))
        .catch(() => !off && setTools([]))
    return () => {
      off = true
    }
    // 只在开始输入命令（query 从无到有）、换 CLI 或项目时读
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [cli, projectId, query === null])

  const kw = (query ?? '').toLowerCase()
  // 自定义命令和内置命令同名时发出去用的是自定义的（服务端先找 CLI 和「所有 Agent」的命令），菜单里只留它
  const own = new Set((cmds ?? []).map((c) => c.name))
  const others: Item[] = [
    ...(cmds ?? []).map((c): Item => ({
      name: c.name,
      description: c.description,
      group: c.kind,
      hint: c.hint,
      source: c.source,
    })),
    ...tools,
  ]
  // 开始打「/」时读一次就够：发送会把输入框清空，下次打「/」读到的就是新的
  const typing = query !== null
  const recent = useMemo(() => (typing ? recentNames(readUsed(), Date.now()) : new Set<string>()), [typing])
  const items = slashRows({
    builtin: builtins(scope).filter((x) => x.action || !own.has(x.name)),
    others,
    kw,
    recent,
    expanded,
  })
  const open = !!cli && query !== null && !closed && (items.length > 0 || cmds === null)

  // 菜单的滚动和高度：选中项跟着 ↑↓ 滚进可视区，矮窗口时压短（见 useMenuBox）
  const box = useMenuBox(active, open, 20)

  // 换了关键词或 CLI：回到第一条，菜单也回到顶部，不用等 ↑↓ 才滚回来
  useEffect(() => {
    setActive(0)
    if (box.current) box.current.scrollTop = 0
    // box 是稳定的 ref，不用进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [kw, cli])

  useEffect(() => {
    if (!open) setExpanded(false)
  }, [open])
  // 展开后把「更多」这一组滚到顶上：选中的位置没变，useMenuBox 不会再滚，不管的话展开的命令都在菜单底下看不见
  useEffect(() => {
    const el = box.current
    const rest = expanded && el?.querySelector<HTMLElement>('[data-group="rest"]')
    if (rest) el!.scrollTop = rest.offsetTop
    // box 是稳定的 ref，不用进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded])

  const pick = (x: Item) => {
    // 「更多」那一行：就地展开，菜单不关；选中的位置不动，正好停在展开后的第一条上
    if (x.group === 'more') return setExpanded(true)
    const el = editor.current
    const v = el?.text() ?? ''
    const caret = el?.caret() ?? v.length
    const start = slashQuery(v, caret)?.start ?? caret
    setClosed(true)
    if (x.action && onAction) {
      const rest = (v.slice(0, start) + v.slice(caret)).trim()
      el?.replace(0, v.length, '')
      setText('')
      onAction(x.action, rest)
      return
    }
    // 命令不写进文字：换成一张行内卡片，光标停到它后面接着写
    const kind: ChipKind = x.group === 'skill' ? 'skill' : 'command'
    el?.replace(start, caret, `${chipMarker(kind, x.name)} `)
  }

  /** 菜单打开时接管上下键、回车、Tab、Esc；返回 true 表示已处理 */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || !items.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const d = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (i + d + items.length) % items.length)
      return true
    }
    if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || e.key === 'Tab') {
      e.preventDefault()
      pick(items[Math.min(active, items.length - 1)])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      setClosed(true)
      return true
    }
    return false
  }

  /** 这句话要发出去了：开头是内置命令的记一次，下次打「/」它就在「常用」里 */
  const sent = (v: string) => {
    const next = noteUsed(readUsed(), v, Date.now())
    if (next) local.setJson(USED_KEY, next)
  }

  /** 发送前：是面板执行的命令（/compact、/review 分支）就直接执行，返回 true 表示不用再发 */
  const intercept = (v: string) => {
    // 选的是 CLI 自己的同名命令（行内卡片）时按命令发，不要当成面板的压缩 / 审查
    if (commandChip(editor.current?.text() ?? '') || scope !== 'task' || !onAction) return false
    const m = /^\/(compact|review)(?:\s+(\S+))?\s*$/.exec(v.trim())
    if (!m) return false
    if (m[1] === 'compact' && m[2]) return false
    onAction(m[1] as SlashAction, m[2] ?? '')
    setText('')
    return true
  }

  const groups: { id: Item['group']; label: string; icon: typeof Terminal }[] = [
    // 还没打字时内置命令分「常用」和「更多」；打了字是在全部里找，合成一组
    { id: 'builtin', label: kw ? t('内置命令') : t('常用命令'), icon: SquareSlash },
    { id: 'rest', label: t('更多命令'), icon: SquareSlash },
    { id: 'more', label: '', icon: ChevronRight },
    { id: 'command', label: t('自定义命令'), icon: Terminal },
    { id: 'skill', label: t('Skill'), icon: BookOpen },
    { id: 'tool', label: t('自建工具'), icon: Hammer },
  ]
  const menu = open ? (
    <ComposerPopover ref={box} role="listbox" aria-label={t('命令')} stretch scroll>
      <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-1 text-caption text-subtle">
        <span className="font-medium text-muted">{getCli(cli)?.name ?? cli}</span>
        <span>{t('↑↓ 选择，回车确认')}</span>
        {cmds === null && <Loader2 className="ml-auto h-3 w-3 animate-spin" />}
      </div>
      {groups.map((g) => {
        const list = items.filter((x) => x.group === g.id)
        if (!list.length) return null
        return (
          <div key={g.id} data-group={g.id}>
            {g.label && <div className="px-2.5 pt-2 pb-0.5 text-caption font-medium text-subtle">{g.label}</div>}
            {list.map((x) => {
              const i = items.indexOf(x)
              return (
                <button
                  key={`${x.group}:${x.name}`}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  data-i={i}
                  onMouseDown={(e) => e.preventDefault()}
                  // 用 mousemove 不用 mouseenter：滚动时列表会在鼠标底下换行，mouseenter 会跟着再改一次选中项，来回抖
                  onMouseMove={() => setActive(i)}
                  onClick={() => pick(x)}
                  title={x.description}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-body',
                    i === active ? 'bg-sel text-fg' : 'text-muted',
                  )}
                >
                  <g.icon className="h-3.5 w-3.5 shrink-0 text-subtle" />
                  {x.group === 'more' ? (
                    <span className="shrink-0">{t('更多命令')}</span>
                  ) : (
                    <span className="shrink-0 font-mono text-fg">/{x.name}</span>
                  )}
                  {x.hint && <span className="shrink-0 font-mono text-caption text-subtle">{x.hint}</span>}
                  <span className="min-w-0 flex-1 truncate text-footnote text-subtle">{x.description}</span>
                  {x.source && (
                    <span className="max-w-[120px] shrink-0 truncate font-mono text-caption text-subtle/80">
                      {x.source}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )
      })}
      {cmds === null && !items.length && (
        <div className="px-2.5 py-2 text-footnote text-subtle">{t('正在读取 Agent 的命令和 Skill…')}</div>
      )}
    </ComposerPopover>
  ) : null

  return { sync, onKeyDown, menu, intercept, sent }
}
