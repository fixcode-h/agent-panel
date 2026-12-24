import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Code2,
  Columns2,
  Copy,
  Ellipsis,
  FileText,
  FolderOpen,
  GitMerge,
  List,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Undo2,
  WrapText,
  FileDiff as FileDiffIcon,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { copyText } from '@/lib/copy-text'
import type { Task } from '@shared/schema'
import type { FileDiff } from '@shared/files'
import { taskInTurn } from '@shared/tasks/resting'
import { fileMerged } from '@shared/turn/merged-back'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useResource } from '@/lib/api/use-resource'
import { editorUrl } from '@/lib/editor-url'
import { useScopedSetting } from '@/lib/useScopedSetting'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton, ToggleIconButton } from '@/components/ui/icon-button'
import { Modal, ModalClose, ModalHeader } from '@/components/ui/modal'
import { Segmented } from '@/components/ui/segmented'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { DIFF_GUTTER, DIFF_HUNK, DIFF_TONE } from '@/components/ui/diff-tone'
import { UnifiedDiff } from '@/components/ui/UnifiedDiff'
import { hunkLabel } from '@/lib/diff-html'
import { useParentUndo } from './parent-undo'
import { undoToast } from './undo-toast'
import { refreshUndone } from './Worktrees'
import { diffStats, inlineDiff, numbered, sideBySide, type InlinePart, type Row } from './diff-rows'

type Diff = Awaited<ReturnType<typeof api.taskDiff>>

/** 折行时的排版：保留缩进和连续空格，超长的路径、URL 也能在任意位置断开 */
const WRAP = 'whitespace-pre-wrap wrap-anywhere'

/** 一次渲染的行数：几万行的 diff 一次铺出来会卡住界面，滚到底再接着加载下一批 */
const PAGE = 500

/** 工具栏右侧「更多」里的一项 */
interface MenuAction {
  label: string
  icon: React.ReactNode
  onSelect: () => void
  title?: string
  danger?: boolean
  disabled?: boolean
}

/** 把路径拆成目录和文件名：窄窗口时先截断目录，文件名始终看得见 */
function splitPath(p: string) {
  const i = p.lastIndexOf('/')
  return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) }
}

/**
 * 差异窗口的头部和正文，两个弹窗共用。
 * 顶部一行是文件路径、增删统计和文件导航；下面一行是视图切换、折行和「更多」操作；
 * 正文单独滚动，长 diff 分批渲染，滚到底再加载下一批。
 */
export function DiffShell({
  path,
  diff,
  stats,
  files,
  onNavigate,
  menu,
  close,
  empty,
  note,
  sidebar,
}: {
  path: string
  /** 差异文本；空字符串表示没有内容，用 empty 说明原因 */
  diff: string
  /** 「改动」列表里已经算好的增删行数，优先于从 diff 里数出来的 */
  stats?: { add: number; del: number }
  /** 同一个列表里的文件，按这个顺序做上一个/下一个导航 */
  files?: string[]
  onNavigate?: (path: string) => void
  menu?: MenuAction[]
  /** 关闭按钮：外层用 Radix 的 Close 包好再传进来 */
  close?: React.ReactNode
  /** 没正文时显示什么（加载中、错误、空态） */
  empty?: React.ReactNode
  /** 正文下面的说明 */
  note?: string
  /** 左侧文件树：给了就在工具栏放收起 / 展开按钮（窄屏文件树本来就不显示） */
  sidebar?: { open: boolean; onToggle: () => void }
}) {
  const [mode, setMode] = useScopedSetting<'split' | 'unified'>(
    'diff-view',
    'default',
    (raw) => (raw === 'unified' ? 'unified' : 'split'),
    (v) => v,
  )
  const [wrap, setWrap] = useScopedSetting<boolean>(
    'diff-wrap',
    'default',
    (raw) => raw !== 'nowrap',
    (v) => (v ? 'wrap' : 'nowrap'),
  )
  // 拆行只跟差异内容走：切折行开关、切对照模式时行数据不重算
  const lines = useMemo(() => diff.split('\n'), [diff])
  const rows = useMemo(() => sideBySide(lines), [lines])
  const plain = useMemo(() => numbered(lines), [lines])
  const counted = useMemo(() => diffStats(lines), [lines])
  // 空差异的判断要遍历整段文本：大 diff 每次重渲染都 trim 一遍太浪费
  const hasText = useMemo(() => diff.trim().length > 0, [diff])
  const scroll = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(PAGE)
  const { dir, name } = splitPath(path)
  const index = files && path ? files.indexOf(path) : -1
  const canNav = !!files && index >= 0 && files.length > 1 && !!onNavigate
  const total = mode === 'split' ? rows.length : plain.length
  const add = stats?.add ?? counted.add
  const del = stats?.del ?? counted.del

  // 换文件、换视图都从第一批重新显示：上一份 diff 的「已经在第几批」不该带到新文件上
  useEffect(() => {
    setShown(PAGE)
    if (scroll.current) scroll.current.scrollTop = 0
  }, [path, mode])

  // Alt + 上下方向键切文件：和按钮同一套顺序，键盘操作不用去点箭头
  useEffect(() => {
    if (!canNav) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      const step = e.key === 'ArrowUp' ? -1 : 1
      const next = files![(index + step + files!.length) % files!.length]
      if (next && next !== path) {
        e.preventDefault()
        onNavigate!(next)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canNav, files, index, path, onNavigate])

  return (
    <>
      <ModalHeader
        icon={FileDiffIcon}
        title={
          <span className="flex min-w-0 items-baseline gap-1">
            {dir && <span className="min-w-0 truncate font-normal text-subtle">{dir}</span>}
            <span className="max-w-[70%] shrink-0 truncate">{name || path}</span>
          </span>
        }
        titleClass="font-mono"
        titleAttr={path}
        close={false}
        actions={close}
        aside={
          canNav && (
            <div className="flex shrink-0 items-center rounded-md bg-field p-0.5">
              <IconButton
                size="2xs"
                icon={ChevronUp}
                label={t('上一个文件')}
                title={t('上一个文件（Alt + ↑）')}
                onClick={() => onNavigate!(files![(index - 1 + files!.length) % files!.length])}
              />
              <span className="px-1 font-mono text-caption text-subtle tabular-nums">
                {index + 1} / {files!.length}
              </span>
              <IconButton
                size="2xs"
                icon={ChevronDown}
                label={t('下一个文件')}
                title={t('下一个文件（Alt + ↓）')}
                onClick={() => onNavigate!(files![(index + 1) % files!.length])}
              />
            </div>
          )
        }
      >
        {(hasText || stats) && (
          <span className="hidden shrink-0 items-center gap-1.5 font-mono text-footnote sm:flex">
            <span className="text-success">+{add}</span>
            <span className="text-danger">-{del}</span>
            {counted.hunks > 0 && <span className="text-subtle">· {t('{n} 处改动', { n: counted.hunks })}</span>}
          </span>
        )}
      </ModalHeader>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b bg-card/95 px-2.5">
        {sidebar && (
          <>
            <IconButton
              size="2xs"
              className="hidden lg:grid"
              icon={sidebar.open ? PanelLeftClose : PanelLeftOpen}
              label={sidebar.open ? t('收起文件列表') : t('显示文件列表')}
              aria-pressed={sidebar.open}
              onClick={sidebar.onToggle}
            />
            <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden />
          </>
        )}
        <Segmented
          size="sm"
          label={t('差异显示方式')}
          value={mode}
          onChange={setMode}
          options={[
            { id: 'split', label: t('左右对照'), icon: Columns2 },
            { id: 'unified', label: t('上下对照'), icon: List },
          ]}
        />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden />
        <ToggleIconButton
          icon={WrapText}
          label={t('折行')}
          title={wrap ? t('长行折行显示') : t('长行不折行，可以左右滚动')}
          pressed={wrap}
          onPressedChange={setWrap}
        />
        {menu && menu.length > 0 && (
          <div className="ml-auto flex shrink-0 items-center">
            <Menu>
              <MenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t('更多操作')} title={t('更多操作')}>
                  <Ellipsis className="h-4 w-4" />
                </Button>
              </MenuTrigger>
              <MenuContent>
                {menu.map((m) => (
                  <MenuItem key={m.label} disabled={m.disabled} title={m.title} danger={m.danger} onSelect={m.onSelect}>
                    {m.icon}
                    {m.label}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </div>
        )}
      </div>
      <div ref={scroll} className="min-h-0 flex-1 overflow-auto bg-(--code-bg)">
        {hasText ? (
          mode === 'split' ? (
            <SplitView rows={rows} wrap={wrap} shown={shown} />
          ) : (
            <UnifiedView diff={diff} file={path} wrap={wrap} shown={shown} />
          )
        ) : (
          empty
        )}
        {hasText && total > shown && (
          <div className="flex justify-center border-t bg-card/80 py-2">
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE)}
              className="cursor-pointer rounded-lg px-3 py-1.5 text-footnote text-accent-text transition-colors hover:bg-sel"
            >
              {t('显示更多（还有 {n} 行）', { n: total - shown })}
            </button>
          </div>
        )}
      </div>
      {note && <p className="shrink-0 border-t bg-card px-4 py-2 text-xs text-subtle">{note}</p>}
    </>
  )
}

/** 行内变化的那一小段：整行已经有底色，这里再深一层标出真正改了哪几个字 */
function Inline({ parts, side }: { parts: InlinePart[]; side: 'left' | 'right' }) {
  return (
    <>
      {parts.map((p, i) =>
        p.changed ? (
          <span key={i} data-diff-mark className={side === 'left' ? DIFF_TONE.del.mark : DIFF_TONE.add.mark}>
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}

/**
 * 左右对照：两列严格等宽，每侧都有自己的行号列；整行按增删着色，修改行再标出行内变化。
 * 折行时两列各占一半、内容各自折行，左右靠网格行对齐；不折行时整块横向滚动，两列仍按同样宽度排。
 * 缺了一侧的行只留中性底色：新增文件整条左栏是空的，染成红色会被当成整段删除。
 */
function SplitView({ rows, wrap, shown }: { rows: Row[]; wrap: boolean; shown: number }) {
  // 不折行时两列的宽度：按最长的一行估（ch 是等宽字体的字宽），左右取同一个值才严格等宽
  const col = useMemo(() => {
    let n = 32
    for (const r of rows) {
      if (r.kind !== 'pair') continue
      // 极长的单行（压缩资源、单行 JSON）按 2000 字封顶：再宽滚动条也没法用，需要时切回折行
      n = Math.max(n, Math.min((r.left?.l.length ?? 0) + 6, 2000), Math.min((r.right?.l.length ?? 0) + 6, 2000))
    }
    return n
  }, [rows])
  return (
    <div className="font-mono text-footnote leading-[1.65]">
      <div className="grid grid-cols-2" style={wrap ? undefined : { width: `max(100%, ${col * 2}ch)` }}>
        {rows.slice(0, shown).map((r, i) => {
          if (r.kind === 'hunk')
            return (
              <div key={i} className={cn('col-span-2', DIFF_HUNK, wrap ? WRAP : 'whitespace-pre')}>
                {hunkLabel(r.l)}
              </div>
            )
          if (r.kind === 'note')
            return (
              <div
                key={i}
                className={cn(
                  'col-span-2 px-3 py-0.5 text-footnote text-subtle/70 italic',
                  wrap ? WRAP : 'whitespace-pre',
                )}
              >
                {r.l}
              </div>
            )
          const changed = !!r.left && !!r.right && r.left.l !== r.right.l
          const inline = changed ? inlineDiff(r.left!.l, r.right!.l) : null
          const cell = (side: 'left' | 'right', c?: { n: number; l: string }, other?: { n: number; l: string }) => {
            const tone = !c
              ? DIFF_TONE.none
              : !other || c.l !== other.l
                ? side === 'left'
                  ? DIFF_TONE.del
                  : DIFF_TONE.add
                : DIFF_TONE.ctx
            return (
              <div key={`${i}-${side}`} className={cn('flex min-w-0', wrap ? WRAP : 'whitespace-pre', tone.row)}>
                {/* 行号列固定宽度：折行时只有内容往下走，行号不跟着挪位；它的底色也是左右两栏的分界 */}
                <span className={cn(DIFF_GUTTER, tone.gutter)}>{c?.n ?? ''}</span>
                <span className={cn('min-w-0 flex-1 pr-4 pl-3', wrap && WRAP)}>
                  {c ? (
                    inline ? (
                      <Inline parts={side === 'left' ? inline.left : inline.right} side={side} />
                    ) : (
                      c.l || ' '
                    )
                  ) : (
                    ''
                  )}
                </span>
              </div>
            )
          }
          return [cell('left', r.left, r.right), cell('right', r.right, r.left)]
        })}
      </div>
    </div>
  )
}

/** 上下对照：和对话里、报告里的 diff 一个画法（components/ui/UnifiedDiff.tsx，照 Claude Code），按文件语言着色 */
function UnifiedView({ diff, file, wrap, shown }: { diff: string; file: string; wrap: boolean; shown: number }) {
  return <UnifiedDiff diff={diff} file={file} wrap={wrap} max={shown} className="overflow-visible" />
}

/**
 * 弹窗里的滚动内容区。
 * 底色铺满整个内容区（连下沿的圆角一起），滚动区本身退到离下沿一个圆角的高度，
 * 这样横向、纵向滚动条都只出现在直边上，不会压进 rounded-2xl 的两个下圆角。
 * 文件预览窗口用；两个差异窗口有自己的头部和滚动区（见 DiffShell）。
 */
export function DialogScroll({
  box,
  children,
  aside,
}: {
  /** 需要滚动定位时（比如跳到某一行）要拿到的滚动容器 */
  box?: React.RefObject<HTMLDivElement | null>
  children: React.ReactNode
  /** 浮在滚动区上、不跟着滚的东西（Markdown 的标题目录） */
  aside?: React.ReactNode
}) {
  return (
    // 代码区不另铺 --code-bg：深色下比弹窗底色暗一截，和标题栏一深一浅显得发黑，直接沿用弹窗底色
    <div className="relative flex min-h-0 flex-1 flex-col pb-4">
      <div ref={box} className="min-h-0 flex-1 overflow-auto">
        {children}
      </div>
      {aside}
    </div>
  )
}

/**
 * 项目里一个文件的改动（接口给的就是 FileDiff）：和任务里的差异共用一套渲染（左右 / 上下对照）。
 * 不提供撤销：项目页面不是任务，说不清「恢复到什么时候」。
 */
export function ProjectDiffDialog({
  path,
  data,
  error,
  onOpenChange,
}: {
  /** 要看的文件；null 时窗口关着 */
  path: string | null
  data: FileDiff | null
  error: string
  onOpenChange: (open: boolean) => void
}) {
  const text = data?.diff ?? ''
  const note = (data?.note ?? '').trim()
  const shown = data?.path || path || ''
  const copyPath = () => void copyText(shown, { done: t('已复制'), fail: false })
  const menu: MenuAction[] = []
  if (shown) menu.push({ label: t('复制路径'), icon: <Copy className="h-4 w-4" />, onSelect: copyPath })
  if (data?.dir && shown)
    menu.push({
      label: t('在编辑器中打开'),
      icon: <Code2 className="h-4 w-4" />,
      onSelect: () => window.open(editorUrl(data.dir, shown)),
    })
  return (
    // 它总是从文件预览窗口里打开，层级要高过那个窗口（stacked）；只看不填，点到外面就关
    <Modal open={!!path} onOpenChange={onOpenChange} title={null} size="diff" bare closeOnOutside stacked>
      <DiffShell
        path={shown}
        diff={text}
        menu={menu}
        close={<ModalClose />}
        empty={
          error ? (
            <p className="p-6 text-body text-danger">{error}</p>
          ) : !data ? (
            <div className="flex h-full items-center justify-center gap-2 text-body text-subtle">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('正在读取差异…')}
            </div>
          ) : note && !text.trim() ? (
            // 后端说明了为什么没有差异（不是 git 仓库、文件没被跟踪），照原话显示
            <p className="p-6 text-body leading-relaxed text-subtle">{note}</p>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-body text-subtle">
              <FileText className="h-5 w-5" />
              {data.git ? t('这个文件还没有改动。') : t('项目不是 git 仓库，也没有拿到这个文件的改动内容。')}
            </div>
          )
        }
        note={note && text.trim() ? note : undefined}
      />
    </Modal>
  )
}

/**
 * 差异窗口：默认左右对照，可以切到上下对照；文件的全部改动用 diff 档（按内容高、接近满宽）。
 * - 给了 path：「更改」里点一个文件，看它和任务开始时相比改了什么，可以在编辑器里打开或撤销
 * - 给了 diff：工具行里的编辑记录，看这一次改了什么
 * - 同时给了 files / onPathChange：可以在「更改」列表里上下切换文件，不用关掉窗口再点
 */
export function DiffDialog({
  task,
  path,
  diff,
  title,
  files,
  onPathChange,
  onOpenChange,
  onReverted,
}: {
  /** 只用到任务的 id、状态和改动列表：工具行里不传整个任务 */
  task: Pick<Task, 'id' | 'status' | 'changes'> &
    Partial<
      Pick<Task, 'awaitingUser' | 'prewarming' | 'steps' | 'messages' | 'projectId' | 'parentTaskId' | 'worktree'>
    >
  path?: string | null
  /** 直接给出差异（工具行里的编辑记录）：不取任务级的差异，也没有撤销 */
  diff?: string
  /** 直接给出差异时窗口标题上的文件名 */
  title?: string
  /** 「更改」列表里的文件顺序，用来做上一个/下一个导航 */
  files?: string[]
  onPathChange?: (path: string) => void
  onOpenChange: (open: boolean) => void
  onReverted: (t: Task) => void
}) {
  const [confirm, setConfirm] = useState(false)
  // 工具行给的差异：不请求接口，也没有撤销
  const own = diff !== undefined
  // 连着翻文件时，前一个文件的差异可能比后一个晚回来：useResource 只认最后一次，晚到的旧结果不会把窗口卡在「正在读取」
  const { data, error, reload } = useResource<Diff>(() => api.taskDiff(task.id, path!), {
    enabled: !!path && !own,
    deps: [task.id, path],
  })
  // 看着的这个文件改动行数变了（Agent 又改了一次）就重新取；新的回来之前留着手上这份，不闪回「正在读取」
  const stamp = task.changes.find((c) => c.path === path)
  const lines = `${stamp?.add}|${stamp?.del}`
  const seen = useRef<string | null>(null)
  useEffect(() => {
    // 刚换到这个文件：上面已经在取了
    if (seen.current === path) void reload()
    seen.current = path ?? null
  }, [path, lines, reload])

  const text = own ? (diff ?? '') : data && data.path === path ? data.diff : ''
  const ready = own || (!!data && data.path === path)
  // 说完停在等下一句（进程还留着）时没人在改文件，可以撤；服务端按同一条判断（server/tasks/routes/actions/revert.ts）
  const running = taskInTurn(task)
  const parent = useParentUndo(task)
  const shown = own ? (title ?? '') : (path ?? '')
  const revert = async () => {
    try {
      const r = await api.revertFile(task.id, path!)
      setConfirm(false)
      if (!r.ok) return void toast.error(t('撤不干净，文件没有动：{reason}', { reason: r.conflicts[0]?.reason ?? '' }))
      onReverted(r.task)
      refreshUndone(task)
      undoToast(t('已撤销「{path}」的改动', { path: path! }), r)
      onOpenChange(false)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const copyPath = () => void copyText(shown, { done: t('已复制'), fail: false })
  const menu: MenuAction[] = []
  if (shown) {
    menu.push({ label: t('复制路径'), icon: <Copy className="h-4 w-4" />, onSelect: copyPath })
    // 路径后面直接给一个「打开所在文件夹」：找文件时不用先去编辑器里定位。
    // 没有任务（AI 创建 / 分析里的编辑行）就找不到目录，不给
    if (task.id)
      menu.push({
        label: t('打开所在文件夹'),
        icon: <FolderOpen className="h-4 w-4" />,
        onSelect: () => api.revealTaskFile(task.id, shown).catch((e) => toast.error((e as Error).message)),
      })
  }
  if (!own && data?.dir && path)
    menu.push({
      label: t('在编辑器中打开'),
      icon: <Code2 className="h-4 w-4" />,
      onSelect: () => window.open(editorUrl(data.dir, path)),
    })
  // 子对话已经合回父对话的不在这里撤；合回以后又改过的只撤到合回时的样子（服务端 revert.ts 同一条）
  const back = own || !path ? '' : fileMerged(task, task.messages ?? [], path)
  if (back === 'all')
    menu.push({
      label: parent.text,
      icon: <GitMerge className="h-4 w-4" />,
      onSelect: () => parent.open?.(),
      disabled: !parent.open,
    })
  else if (!own && (data?.git || data?.kept))
    menu.push({
      label: t('撤销改动'),
      icon: <Undo2 className="h-4 w-4" />,
      onSelect: () => setConfirm(true),
      danger: true,
      disabled: running,
      title: running
        ? t('对话正在执行，等这一轮结束后再撤销')
        : back
          ? t('恢复成上次合回父对话时的样子')
          : t('恢复成任务开始时的样子'),
    })

  return (
    <>
      {/* 只看不填：点到外面就关 */}
      {/* 编辑工具那一次的改动（own）通常就几行：窄一些、跟着内容高，最高到视口；文件的全部改动用 diff 档 */}
      <Modal
        open={own || !!path}
        onOpenChange={onOpenChange}
        title={null}
        size={own ? 'fit' : 'diff'}
        bare
        closeOnOutside
      >
        <DiffShell
          path={shown}
          diff={text}
          // 按留底拼的差异直接数它自己的行数：列表上的可能是工具调用报的（见 shared/conv-changes.ts 的 changeList）。
          // 没有留底的（带 note）不知道改了几行，写 +0 会让人以为没改
          stats={stamp && !data?.kept && !data?.note ? { add: stamp.add, del: stamp.del } : undefined}
          files={own ? undefined : files}
          onNavigate={own ? undefined : onPathChange}
          menu={menu}
          close={<ModalClose />}
          empty={
            error ? (
              <p className="p-6 text-body text-danger">{error.message}</p>
            ) : !ready ? (
              <div className="flex h-full min-h-32 items-center justify-center gap-2 text-body text-subtle">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('正在读取差异…')}
              </div>
            ) : (
              <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 p-8 text-center text-body text-subtle">
                <FileText className="h-5 w-5" />
                {own
                  ? t('这次修改没有给出改动内容。')
                  : data?.git
                    ? t('和任务开始时相比没有差异。')
                    : data?.note || t('项目不是 git 仓库，Agent 也没有给出这个文件的改动内容。')}
              </div>
            )
          }
          note={
            !own && data && !data.git && text.trim()
              ? data.kept
                ? t('项目不是 git 仓库：这里是这个对话每一轮对它的改动，按时间先后排列。')
                : t('项目不是 git 仓库：这里是 Agent 每次修改这个文件时给出的改动，按时间先后排列。') +
                  (data.note ? ` ${data.note}` : '')
              : undefined
          }
        />
      </Modal>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('撤销这个文件的改动？')}
        description={
          data?.before
            ? undefined
            : back
              ? t('「{path}」会恢复成上次合回父对话时的样子，已经合回去的不会动。', { path: path ?? '' })
              : t('「{path}」会恢复成任务开始时的样子；任务里新建的文件会被删除。', { path: path ?? '' })
        }
        blocked={
          data?.before ? t('这个文件在任务开始前就有没提交的改动，撤销会一起丢掉，请在编辑器里手动处理。') : undefined
        }
        confirmText={t('撤销')}
        onConfirm={revert}
      />
    </>
  )
}
