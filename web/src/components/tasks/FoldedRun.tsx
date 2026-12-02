/**
 * 一轮回复和它收尾后的折叠（设计稿：项目共享目录 designs/回复折叠与派单行重设计-设计稿.md）：
 * ChatReply 把一轮切成几段，FoldedRun 按 web/src/lib/fold.ts 的 foldLayout 把一段摆出来。
 * 从 Messages.tsx 拆出来：那边只留单条消息、过程行和运行区
 */
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Task, TaskMessage } from '@shared/schema'
import { t } from '@shared/i18n'
import { FoldBar } from '@/components/ui/fold-bar'
import { useData } from '@/lib/data'
import { useAiLook } from '@/lib/ai-look'
import { useAgentView } from '@/lib/agent-view'
import {
  addFoldCut,
  displayPrefs,
  foldCuts,
  foldLayout,
  replyText,
  segOpenOf,
  splitFolds,
  toggleSegOpen,
  unfoldedText,
} from '@/lib/fold'
import { componentsSnapshot, subscribeComponents } from '@/lib/appearance'
import { staysOut } from '@/lib/fold-dispatch'
import { usePlugins } from '@/plugins/registry'
import { pickToolCard } from '@/plugins/tool-cards'
import { dedupePeerReports } from '@/lib/peer-dedupe'
import { ReplyFrame } from '@/components/chat/ChatMessage'
import { AgentMessage, inlineEntry, lastIndex, Msgs, RunningFooter, StickyAuthor, type Author } from './Messages'
import { NoteMessage } from './SystemNote'
import { ToolRow } from './ToolRow'
import { runningTools } from './RunningNow'
import { ConvChangesCard } from './TurnChanges'
import { DoneEvidenceCard } from './DoneEvidenceCard'
import { TurnOutputsCard } from './TurnOutputsCard'
import { useEffortOf } from './ChatModelPicker'
import { DispatchSlot, InlineRoutes, useDispatchOpen, useRouteAnchors } from './route-context'

/**
 * 折叠行：折起来的那部分做了什么、几次失败；整行点都能展开收起（共用的 FoldBar，外观在设置 → 组件 →「折叠条」调）
 */
function FoldLine({
  part,
  open,
  onToggle,
  ids,
  stopped,
  sub,
}: {
  part: { parts: string[]; failed: number }
  open: boolean
  onToggle: () => void
  /** 这一块的消息 id：搜索跳转要知道「目标在哪一段」（见 message-anchor） */
  ids?: string
  /** 对话停在这一段、又没说完：行尾弱化写「已停止」 */
  stopped?: boolean
  /** 不是第一行折叠条：比名字下面那行再淡一点 */
  sub?: boolean
}) {
  return (
    <FoldBar
      data-fold-msgs={ids}
      data-fold={sub ? 'coord' : 'main'}
      open={open}
      onToggle={onToggle}
      title={open ? t('收起过程') : t('展开过程')}
      hint={open ? t('收起过程') : t('展开过程')}
    >
      <span className="truncate">{part.parts.join(' · ')}</span>
      {part.failed > 0 && <span className="shrink-0 text-danger">{t('{n} 次失败', { n: part.failed })}</span>}
      {stopped && <span className="shrink-0">· {t('已停止')}</span>}
    </FoldBar>
  )
}

/**
 * 一段完成的输出（一个节点、一轮对话）：按展示规则（ADR 0090「只折过程，不折话」）摆——
 * 报告、最后一段话、要人看的（报错、提问、对话间消息）、还没办完的派单留在原位，相邻的过程合成一行行折叠条，
 * 第一行折叠条在名字下面，后面的淡一档。执行中的那段照常流式显示，回复一完成过程就收起，话不动。
 * 摆法全在 foldLayout 里，这里只按结果画
 */
export function FoldedRun({
  msgs,
  task,
  teamNames,
  live,
  author,
  command,
  hideAuthor,
  stickyAuthor,
  running,
  foldId,
  stopped,
}: {
  msgs: TaskMessage[]
  task?: Task
  teamNames: Set<string>
  live?: boolean
  author?: Author
  /** 启动这些回复的命令 */
  command?: string[]
  /** 名字和模型由外面统一显示（对话一轮的吸顶署名） */
  hideAuthor?: boolean
  /** 展开时名字行吸顶（按 Agent 显示的对话） */
  stickyAuthor?: boolean
  /** 还在运行的工具、后台命令和子对话：放在这一段最后，不收进折叠 */
  running?: React.ReactNode
  /** 这一段在一轮里的标识（`轮 key#第几段`）：每行折叠条展开 / 收起的状态按它记，重新挂载、来新内容都不会被打回收起 */
  foldId?: string
  /** 对话停在这一段：最后一行折叠条尾写「已停止」 */
  stopped?: boolean
}) {
  // AI 分析窗口里过程默认展开（设计稿把读取、搜索、运行一行行列出来，看得到它查了什么）；用户点过的照记下的来
  const ai = useAiLook()
  // 没有 foldId 的地方（工作流节点、设计页）展开状态只记在组件里
  const [local, setLocal] = useState<Record<number, boolean>>({})
  const prefs = useDisplayPrefs()
  const plugins = usePlugins().web
  const orphan = useRouteAnchors()
  const isOpen = useDispatchOpen()
  const { agents } = useData()
  const { modelOf } = useAgentView()
  const effortOf = useEffortOf()
  const same = { task, teamNames, author, command }
  // 子对话、子任务做完了也不折（staysOut）；没有派单上下文的地方（工作流节点、设计页）照旧都折
  const layout = live
    ? undefined
    : foldLayout(msgs, isOpen && ((d) => staysOut(d, isOpen)), prefs, (x) => !!pickToolCard(plugins, x))
  const folds = layout?.items.filter((x) => x.kind === 'fold' && x.show) ?? []
  // 没有可折的过程：整段照常显示，还在运行的东西接在后面
  if (!layout || layout.flat || !folds.length)
    return (
      <>
        <Msgs msgs={msgs} {...same} live={live} hideAuthor={hideAuthor} stickyAuthor={stickyAuthor} />
        {running}
      </>
    )
  const rowId = (k: number) => (foldId ? `${foldId}~${k}` : '')
  const isRowOpen = (k: number) => local[k] ?? (foldId ? segOpenOf(rowId(k), ai) : ai)
  const flip = (k: number) => setLocal((s) => ({ ...s, [k]: foldId ? toggleSegOpen(rowId(k), ai) : !(s[k] ?? ai) }))
  // 名字行：这一段第一条 Agent 消息的 Agent；要吸顶时放在整段外面（理由见 Msgs）
  const head = msgs.find((m) => m.role === 'agent')
  const sticky = !author && stickyAuthor && head && agents.find((x) => x.id === head.agentId)
  const noName = hideAuthor || !!sticky
  const lastFold = folds[folds.length - 1]
  const shownRoutes = new Set<string>()
  // 分诊对不上派单时挂在消息后面（旧数据）：每条消息只挂一次，挂在它最后出现的地方
  const routesOf = (ids: string[]) =>
    ids
      .filter((id) => orphan.has(id) && !shownRoutes.has(id) && shownRoutes.add(id))
      .map((id) => <InlineRoutes key={`r-${id}`} msgId={id} />)
  let named = false
  let foldNo = 0
  const nodes = layout.items.map((it, n) => {
    if (it.kind === 'fold') {
      if (!it.show) return null
      const k = foldNo++
      const open = isRowOpen(k)
      const line = (
        <FoldLine
          part={it}
          open={open}
          onToggle={() => flip(k)}
          ids={it.msgs.map((m) => m.id).join(' ')}
          stopped={stopped && it === lastFold && n === layout.items.length - 1}
          sub={k > 0}
        />
      )
      // 第一行折叠条放在名字下面：没有名字时自己画一个只带名字的头
      const top =
        !named && head ? (
          <AgentMessage
            m={{ ...head, text: '', thinking: '', tools: [], modelMs: undefined }}
            {...same}
            hideProcess
            hideAuthor={noName}
            slot={line}
            slotKey={`${it.parts.join('·')}|${it.failed}|${open ? 1 : 0}|${stopped ? 1 : 0}`}
          />
        ) : (
          line
        )
      named = named || !!head
      return (
        <div key={`f${n}`} className="flex min-w-0 flex-col gap-2">
          {top}
          {open && <Msgs msgs={it.msgs} {...same} hideAuthor compactFirst />}
          {routesOf(it.msgs.map((m) => m.id))}
        </div>
      )
    }
    if (it.kind === 'agent') {
      const node = (
        <Fragment key={`a${n}`}>
          <AgentMessage m={it.msg} {...same} hideAuthor={noName} compact={named} />
          {routesOf([it.msg.id])}
        </Fragment>
      )
      named = true
      return node
    }
    const m = it.msg
    return (
      <Fragment key={`k${n}`}>
        {it.note &&
          (inlineEntry(m, task, teamNames) ?? (m.role === 'system' && <NoteMessage m={m} msgs={msgs} task={task} />))}
        {(it.tools.length > 0 || it.spawned) && (
          <div className="proc-list flex flex-col">
            {it.spawned && <DispatchSlot msgId={m.id} tool={-1} />}
            {it.tools.map((k) => (
              <DispatchSlot key={k} msgId={m.id} tool={k} fallback={<ToolRow tool={m.tools[k]} task={task} />} />
            ))}
          </div>
        )}
        {routesOf([m.id])}
      </Fragment>
    )
  })
  return (
    <>
      {sticky && (
        <StickyAuthor
          author={{
            name: sticky.name,
            cli: sticky.cli,
            icon: sticky.icon,
            model: modelOf(sticky),
            effort: effortOf(sticky),
            command,
          }}
        />
      )}
      {nodes}
      {running}
    </>
  )
}

/** 设置 → 组件 →「折叠规则」：改了马上按新规则重摆 */
function useDisplayPrefs() {
  const style = useSyncExternalStore(subscribeComponents, componentsSnapshot)
  return useMemo(() => displayPrefs(style), [style])
}

/**
 * 通用对话里的一轮回复（工作流以外的 AI 对话都用它）：思考、工具调用和说明按发生的顺序流式显示，
 * 传了 fold 时回复完成后收进一个折叠（项目对话、UI 设计的 AI 对话都传）；完成后下面是时间、复制和各个对话自己的操作
 */
export function ChatReply({
  msgs,
  task,
  teamNames,
  live,
  author,
  command,
  hoistSticky,
  actions,
  last,
  latest,
  fold,
  children,
}: {
  msgs: TaskMessage[]
  task?: Task
  teamNames: Set<string>
  live?: boolean
  /**
   * 回复完成后思考、工具调用和中间的说明收进一个折叠，和 Claude Code 一样（项目对话、UI 设计的 AI 对话都用）。
   * 不传时整轮过程一路平铺，只给不想折叠的调用方用
   */
  fold?: boolean
  author?: Author
  /** 启动这一轮的命令：按 Agent 显示的对话没有 author，用这个显示在名字那行最右边 */
  command?: string[]
  /**
   * 吸顶署名交给外层（消息列表）渲染到回复体外面：放在 reply-body 里时粘性包含块只有这一段回复的高度，
   * 滚过回复后面的用户消息就断开了；TaskView 会把一轮回复和后面的用户消息放进同一个容器
   */
  hoistSticky?: boolean
  actions?: React.ReactNode
  /** 最后一轮：操作一直显示 */
  last?: boolean
  /**
   * 对话里的最新一轮（和父对话自己在不在跑无关）：
   * 运行区的子对话按它列。以前直接用 last，而 last 含「父对话没在跑」，
   * 于是父对话自己在跑时运行区整段不渲染，子对话一条也列不出来。
   */
  latest?: boolean
  /** 回复下面、时间上面的内容（例如需要的图片、AI 问的问题） */
  children?: React.ReactNode
}) {
  // 外层负责吸顶署名时，这里算好是谁：和 Msgs 里那套判定一致（这一段里第一条回复的 Agent）
  const { agents } = useData()
  const { modelOf } = useAgentView()
  const effortOf = useEffortOf()
  const prefs = useDisplayPrefs()
  // 旧数据里同一个子对话的同一份汇报被写了两遍：这一轮显示前先收成一条（见 peer-dedupe）
  const list = dedupePeerReports(msgs)
  // 这一轮收尾时折到第几条消息：之后子对话的回报、后台命令结果又进来、CLI 被重新拉起来时，
  // 前面那段保持折叠，新过程接在它的最后一条回复后面继续显示，不把整轮重新铺开
  const key = list[0]?.id ?? ''
  const [cuts, setCuts] = useState<number[]>(() => foldCuts(key))
  useEffect(() => {
    // 不是执行中就记下收尾位置：第一次画出来就已经收尾（刷新、切回页签、被下面的计划卡片挤成非最后一段）
    // 也要记，否则之后子对话回报把它重新拉起来接着输出时，前面这段会被当成执行中整段铺开。
    // 记录不会重复：位置没往前走时 addFoldCut 返回原来的数组
    if (live) return
    setCuts(addFoldCut(key, list.length))
  }, [key, live, list.length])

  // 一段已经收尾、又有新内容进来时分成几段：前面的段始终折叠，只有最后一段跟着 live 走
  const parts = fold ? splitFolds(list, cuts) : [list]
  // 运行区（子对话、子任务、后台命令、工作流运行）挂在最新一段的总结下面；
  // 结果推回来开了新的一段，就跟着挂到新的总结下面
  const lastPart = lastIndex(parts, (p) => p.length > 0)
  // 吸顶头放在回复体外面时由 ChatReply 渲染，名字还是要和 Msgs 里一样取这一段第一条回复的 Agent
  const firstAgent = hoistSticky ? parts[0]?.find((m) => m.role === 'agent') : undefined
  const firstAgentDef = firstAgent ? agents.find((x) => x.id === firstAgent.agentId) : undefined
  const hoistedAuthor: Author | undefined = hoistSticky
    ? (author ??
      (firstAgentDef
        ? {
            name: firstAgentDef.name,
            cli: firstAgentDef.cli,
            icon: firstAgentDef.icon,
            model: modelOf(firstAgentDef),
            effort: effortOf(firstAgentDef),
            command,
          }
        : undefined))
    : undefined
  const body = (
    <>
      {author && !hoistSticky && <StickyAuthor author={author} />}
      {/* 回复完成后思考、工具调用和中间的说明自动收进一个折叠，折叠行写这段做了什么 */}
      {parts.map((part, i) => {
        if (!part.length) return null
        const tail = i === parts.length - 1
        // 名字只在第一段显示一次，后面几段接着上面那段接着写；
        // 按 Agent 显示的对话没有外面的署名栏，名字行自己吸顶，和按 CLI 显示的一样
        // 吸顶头由外层渲染时，这一段的正文不再自己画名字行
        const same = { msgs: part, task, teamNames, author, command, hideAuthor: !!author || hoistSticky || i > 0 }
        if (!fold) return <Msgs key={i} {...same} live={live} stickyAuthor={!author && !hoistSticky} />
        const isLive = !!live && tail
        const isTail = i === lastPart
        // 子对话和后台命令只在最新的一轮上列。两者都跟 latest 走：latest 已经跳过尾部刚发出的
        // 用户消息（见 latest-turn），发送的一瞬间它们不会整块消失；以前后台命令在对话停着时
        // 看 last（「最后一段」），尾部多了用户消息就会和子对话分叉，两行一起闪一下
        const kids = !!latest && isTail
        const jobs = kids
        // 运行区放在这一段的总结下面（它自己判空：没东西时连分割线也不画）。
        // 不是最新的一段也可能有没收尾的工具（子对话回报把它顶下去了），那些工具仍归它自己列；
        // 子对话、后台命令、工作流运行只在最新的一段列，旧段不重复
        const footer = (
          <RunningFooter
            task={task}
            msgs={msgs}
            live={isLive}
            tools={runningTools(part)}
            jobs={jobs}
            kids={kids}
            last={last}
            latest={latest}
            isTail={isTail}
          />
        )
        // 整个对话改了哪些文件：只在对话停下来以后、挂在最后一轮的最后一段下面（用户要的是整个对话的，
        // 不是每一轮总结下面各一张）；对话还在跑时不出，跑完才出
        const convCard = task && !isLive && last && isTail && !task.working
        // 更早的一轮：本轮产出留在它自己下面，用户发了下一条也不消失（ADR 0090）
        const oldOutputs = task && !live && !last && isTail && !latest
        return (
          <FoldedRun
            key={i}
            {...same}
            live={isLive}
            foldId={`${key}#${i}`}
            // 对话停下了、这一段又没说完：折叠行尾写「已停止」
            stopped={!!task && !!last && isTail && !task.working && task.status === 'stopped'}
            stickyAuthor={!author && !hoistSticky && i === 0}
            running={
              convCard ? (
                <>
                  {/* 本轮产出只看这一轮（用户最后一次发话以后），不累加：新的一轮结束后换成新一轮的 */}
                  <TurnOutputsCard task={task!} />
                  <DoneEvidenceCard task={task!} />
                  <ConvChangesCard task={task!} />
                  {footer}
                </>
              ) : oldOutputs ? (
                <>
                  <TurnOutputsCard task={task!} round={list} />
                  {footer}
                </>
              ) : (
                footer
              )
            }
          />
        )
      })}
      {children}
    </>
  )
  // 正文比回复头缩进一格（reply-body）：图标在最左，名字、正文、下面的复制按钮在同一条竖线上
  // 吸顶头要跨过后面的用户消息时放在回复体外面（hoistSticky），由 TaskView 的分组容器当粘性包含块
  if (live)
    return (
      <>
        {hoistedAuthor && <StickyAuthor author={hoistedAuthor} />}
        <div className="reply-body flex flex-col gap-2">{body}</div>
      </>
    )
  const replies = list.map(replyText).filter((x, i) => list[i].role === 'agent' && x.trim())
  const text = replies.map((x) => x.trim()).join('\n\n')
  // 朗读只念没折叠的部分：每一段收尾后留在外面的话；不折叠的对话整轮都在外面，念全部
  const spoken = fold
    ? parts
        .map((p) => unfoldedText(p, prefs))
        .filter(Boolean)
        .join('\n\n')
    : text
  return (
    <>
      {hoistedAuthor && <StickyAuthor author={hoistedAuthor} />}
      <ReplyFrame text={text} at={list.at(-1)?.at} actions={actions} always={last} speak={{ id: key, text: spoken }}>
        <div className="reply-body flex flex-col gap-2">{body}</div>
      </ReplyFrame>
    </>
  )
}
