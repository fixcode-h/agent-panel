import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/toast'
import { ArrowUp, Bot, Check, ChevronDown, CornerDownRight, FolderGit2, GitBranch, MessageSquare } from 'lucide-react'
import { type ParamValues, type Project, type Task } from '@shared/schema'
import { forSend, takeWorkflow } from '@shared/composer'
import { resolveParams } from '@shared/agents/role'
import { relatedTasks } from '@shared/related'
import { canStartFlow, withWorkflow } from '@shared/flow/run'
import { api } from '@/lib/api'
import { useData, useTasks } from '@/lib/data'
import { cn } from '@/lib/utils'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger, menuItem } from '@/components/ui/menu'
import { useDirInfo } from '@/components/projects/DirPicker'
import { ChatModelPicker, useChatRun, type ChatRun } from './ChatModelPicker'
import {
  ATTACHMENT_PROMPT,
  AttachMenu,
  DropHint,
  FileRefHint,
  useAttachments,
  useFileMention,
} from '@/components/chat/Attachments'
import { useComposerChips } from '@/components/chat/composer-chips'
import { useSlashMenu } from '@/components/chat/SlashMenu'
import { RichInput, type RichInputHandle } from '@/components/chat/RichInput'
import { useDraft } from '@/components/chat/ChatComposer'
import { AskToggle, useNewAskUser } from '@/components/chat/AskToggle'
import { ElementPickButton } from '@/components/chat/ElementPicker'
import { SpeechButton } from '@/components/chat/SpeechButton'
import { ParamsChip } from '@/components/agents/ParamFields'
import { AgentPicker } from '@/components/agents/AgentPicker'
import { ProjectRoleChip } from './ProjectRoleChip'
import { pickableChatRole, scopeOf } from '@shared/conv-mode'
import { t } from '@shared/i18n'
import { agentRun, defaultSettings } from '@shared/settings'
import { ConvBudgetChip } from './ConvBudgetChip'

export const chip =
  'inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-body text-muted transition-colors hover:bg-sel hover:text-fg data-[state=open]:bg-sel'

import { newTaskHint } from './composer-hint'
/**
 * 新建任务的输入框，参考 Claude Code：上面写要做的事，下面一排选项选项目、Agent，从「+」里可以引入工作流。
 * 一律新建对话；引入了工作流时第一条要求点名它，由这个父对话启动（ADR 0044，不再新建老的工作流任务）。
 * 传了 project 时项目固定。
 */
export function TaskComposer({
  project: fixed,
  onCreated,
  autoFocus,
  standalone,
  plugin,
  fill,
}: {
  project?: Project
  onCreated: (t: Task) => void
  autoFocus?: boolean
  /** Chat 模式的聊天：不属于任何项目，只能直接和 Agent 对话 */
  standalone?: boolean
  /**
   * 新对话归哪个插件（task.plugin，插件整页里的新建输入框，例如模型设计；ADR 0059）：和 standalone 一起用，
   * 不选 Chat 角色（插件自己给工具和说明），草稿单独记
   */
  plugin?: string
  /** 从外面填进输入框的话（首页的示例任务）：n 每次点都变，同一句点两次也重新填 */
  fill?: { text: string; n: number }
}) {
  const { workflows, agents, projects, loading, settings } = useData()
  const { tasks } = useTasks()
  const [projectId, setProjectId] = useState(() => {
    try {
      return fixed?.id ?? localStorage.getItem('last-project') ?? ''
    } catch {
      return fixed?.id ?? ''
    }
  })
  const project = standalone ? undefined : (fixed ?? projects.find((p) => p.id === projectId) ?? projects[0])
  // 项目里新建的对话默认用项目设置的 Agent。勾选「用项目 Agent」时按项目设置解析：
  // 没有设置、或那个 Agent 已删除/停用时不用角色，直接跟随 CLI；不勾选时一律不用 Agent 角色
  const [useAgent, setUseAgent] = useState(true)
  // Chat 页的聊天不属于任何项目：默认是内置「助手」（存空 id，运行时按它跑，CLI 和模型照旧在这里选），
  // 有自建的 Chat 角色时可以换成它们；只列 Chat 角色，项目里只用 Agent 角色（ADR 0038）
  const [chatRole, setChatRole] = useState('')
  const chatRoles = agents.filter(pickableChatRole)
  // 这一个对话换的主对话角色（ProjectRoleChip，ADR 0089）：空着用项目设置的
  const [projectRole, setProjectRole] = useState('')
  const wanted = standalone ? (plugin ? '' : chatRole) : useAgent ? projectRole || (project?.defaultAgentId ?? '') : ''
  const agent = agents.find((a) => a.id === wanted && a.enabled && scopeOf(a) === (standalone ? 'chat' : 'agent'))
  const agentId = agent ? wanted : ''
  const byCli = !agentId
  // Agent 的参数在新建时选好，对话开始后不能再改。换 Agent 时把上一个 Agent 的值清掉
  const [params, setParams] = useState<ParamValues>({})
  const [paramsFor, setParamsFor] = useState(agentId)
  if (paramsFor !== agentId) {
    setParamsFor(agentId)
    setParams({})
  }
  const agentParams = agent?.params ?? []
  const missing = byCli || !agent ? [] : resolveParams(agentParams, params).missing
  // 开关只放图标，用来说明的话：项目没设置 Agent 时勾着也等于不用角色，要说清楚
  const agentTitle = !useAgent
    ? t('直接和 Agent 对话，不带角色的角色设定（点一下改回用项目设置的角色）')
    : agent
      ? t('这个对话用「{name}」的角色设定和参数，开始后不能再改（点一下改成不用角色）', { name: agent.name })
      : wanted && !agent
        ? t('项目设置的角色已删除或停用，这个对话直接和 Agent 对话（点一下改成不用角色）')
        : t(
            '项目设置里选了「无角色」，这个对话直接和 Agent 对话；在项目设置里选一个角色才会用角色（点一下改成不用角色）',
          )
  // 对话直接选 CLI 和模型（用默认 Agent 执行）；空值表示默认，实际的值由 useChatRun 算出
  const [chat, setChat] = useState<ChatRun>({ cli: '', model: '', effort: '' })
  const chatRun = useChatRun(chat).run
  // 没发出去的内容按模式各自记住：切到别的模式再回来还在
  const draftKey = plugin
    ? `new:plugin:${plugin}`
    : standalone
      ? 'new:chat'
      : fixed
        ? `new:project:${fixed.id}`
        : 'new:agent'
  const [prompt, setPrompt] = useDraft(draftKey)
  // 「+」里引入工作流：只有项目里、用的角色能启动工作流时才有这一项；选中的插成输入框里的一张工作流卡片
  const canFlow = !standalone && !!project && canStartFlow(agents, agentId)
  const [busy, setBusy] = useState(false)
  // 「独立分支」默认按项目设置（isolateByDefault，默认不勾，用户 2026-11-05 定），换了项目回到那个项目的默认
  const isolateDefault = project?.isolateByDefault ?? false
  const [isolate, setIsolate] = useState(isolateDefault)
  const [isolateFor, setIsolateFor] = useState(project?.id)
  if (isolateFor !== project?.id) {
    setIsolateFor(project?.id)
    setIsolate(isolateDefault)
  }
  const [askUser, setAskUser] = useNewAskUser()
  // 这个对话单独设的用量上限（A6 ①）：换了项目清掉，上限是按项目里的这件事设的
  const [convBudget, setConvBudget] = useState({ tokens: 0, costUsd: 0 })
  const [budgetFor, setBudgetFor] = useState(project?.id)
  if (budgetFor !== project?.id) {
    setBudgetFor(project?.id)
    setConvBudget({ tokens: 0, costUsd: 0 })
  }
  // 费用算不算得出来看这一轮实际用的 CLI 和模型：用角色时按角色的
  const costRun = byCli ? chatRun : agent ? agentRun(agent, settings ?? defaultSettings()) : chatRun
  const editor = useRef<RichInputHandle>(null)
  const files = useAttachments(draftKey)
  // 首页点了示例：换掉输入框里的内容并把光标放进去，用户改两句就能发
  useEffect(() => {
    if (!fill) return
    setPrompt(fill.text)
    editor.current?.focus()
    // 只跟着这次点击（n）走；setPrompt 换草稿键时会变，不该因此再填一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [fill?.n])
  // Chat 页的新建输入框没有项目：@ 在所有项目里一起搜
  const mention = useFileMention(project, editor, files, standalone ? projects : [])
  const chips = useComposerChips({ files, editor, text: prompt, change: setPrompt })
  const { addFiles, addReady, drop } = chips
  // 「/」菜单：按选的 CLI 列
  const slash = useSlashMenu({
    cli: chatRun.cli,
    projectId: project?.id,
    scope: 'new',
    setText: setPrompt,
    editor,
  })

  // 独立分支要靠 git worktree，只有 git 仓库能用
  const dir = useDirInfo(project?.path ?? '')
  const canIsolate = !!project && !!dir?.gitBranch
  const busyProject = !!project && tasks.some((x) => x.projectId === project.id && x.working)

  const canStart =
    (standalone || !!project) &&
    // 只放了还没选帧的视频也能点发送：发送时打开截帧弹窗选帧
    (!!prompt.trim() || files.attachments.length > 0 || !!files.needPicks) &&
    (byCli ? !!chatRun.cli : !!agent) &&
    // 要问用户的参数没选好时不能开始：服务端也会拒绝，这里先挡住并让「参数」按钮显示警告
    !missing.length &&
    !busy &&
    !files.uploading

  // 引入了工作流就是要新开一次，不提示发到已有的对话
  const named = !!takeWorkflow(prompt).name
  // 项目首页：要求看起来和已有的对话是同一件事时，提示可以直接发过去接着做，不用新开一个对话从头了解
  const asked = useDeferredValue(prompt)
  const related = useMemo(
    () =>
      fixed && !named
        ? relatedTasks(
            asked,
            tasks.filter(
              (x) => x.projectId === fixed.id && !x.parentTaskId && !x.flowRun?.owner && !x.archived && !x.imported,
            ),
          )
        : [],
    [asked, tasks, fixed, named],
  )
  const sendTo = async (id: string) => {
    if ((!prompt.trim() && !files.attachments.length && !files.needPicks) || busy || files.uploading) return
    // 视频卡片换成选好的帧；还有没选帧的视频时先打开截帧弹窗
    const text = files.prepare(prompt)
    if (text === null) return
    setBusy(true)
    try {
      onCreated(
        await api.sendMessage(id, forSend(text, files.attachments.length ? ATTACHMENT_PROMPT : ''), files.attachments),
      )
      setPrompt('')
      files.clear()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const start = async () => {
    if (!canStart) return
    // 视频卡片换成选好的帧；还有没选帧的视频时先打开截帧弹窗
    const text = files.prepare(prompt)
    if (text === null) return
    setBusy(true)
    try {
      try {
        if (project) localStorage.setItem('last-project', project.id)
      } catch {}
      // 引入了工作流（行内的工作流卡片）：第一条要求点名它，由这个父对话启动（ADR 0044）
      const said = withWorkflow(text, workflows)
      onCreated(
        await api.createTask({
          projectId: project?.id ?? '',
          mode: 'chat',
          workflowId: '',
          agentId,
          cli: byCli ? chatRun.cli : '',
          model: byCli ? chatRun.model : '',
          effort: byCli ? chatRun.effort : '',
          // 参数跟着 Agent 走：没有 Agent 角色（直接对话）时没有参数可选
          params: byCli ? {} : params,
          prompt: forSend(said, files.attachments.length ? ATTACHMENT_PROMPT : ''),
          attachments: files.attachments,
          // 只有打开了「独立分支」才传；子对话一律不建独立分支
          isolate: canIsolate && isolate ? true : undefined,
          askUser,
          plugin,
          ...(project && (convBudget.tokens || convBudget.costUsd) ? { convBudget } : {}),
        }),
      )
      setPrompt('')
      files.clear()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // 独立分支：和 Agent 开关一样只显示图标，放在输入框里。只有顶层对话能开，子对话都跟着父对话的目录
  const isolateSwitch = canIsolate && (
    <button
      type="button"
      role="switch"
      aria-checked={isolate}
      aria-label={t('独立分支')}
      onClick={() => setIsolate((v) => !v)}
      title={t(
        '独立分支：对话一创建就开单独的 git 分支和目录，在里面执行，不改动项目目录，完成后再决定合并还是丢弃；父对话的子对话也从这个分支开出、合回这里',
      )}
      className={cn(chip, 'w-8 justify-center px-0', isolate ? 'text-accent-text hover:opacity-80' : 'text-subtle')}
    >
      <GitBranch className="h-4 w-4 shrink-0" />
    </button>
  )

  return (
    <div className="flex flex-col gap-3">
      {/* 输入框贴在页面底部，相关的对话列在它上方，跟着输入一起看到 */}
      {related.length > 0 && (
        <div className="-mb-1 flex flex-col gap-1 px-1" aria-label={t('可能相关的对话')}>
          <span className="text-xs text-subtle">{t('看起来和这些对话是同一件事，可以直接发过去接着做：')}</span>
          {related.map(({ task: x }) => (
            <button
              key={x.id}
              type="button"
              disabled={busy}
              onClick={() => sendTo(x.id)}
              title={t('把这条要求发到「{title}」', { title: x.title })}
              className="group flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-body text-muted transition-colors hover:bg-sel hover:text-fg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-subtle" />
              <span className="min-w-0 flex-1 truncate">{x.title}</span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-subtle group-hover:text-accent-text">
                <CornerDownRight className="h-3.5 w-3.5" />
                {t('发到这里')}
              </span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={chips.dropRef}
        {...drop.container}
        className={cn(
          // 照 Claude Code 的输入框：一圈细线 + 很淡的大半径投影微微浮起，聚焦时投影加深、边线提一档，不套彩色光圈
          'composer-shell relative rounded-3xl border border-pop-edge bg-card shadow-(--composer-shadow) transition-[border-color,box-shadow] duration-(--dur-base) ease-(--ease-snap) focus-within:border-line-strong focus-within:shadow-(--composer-shadow-focus) dark:focus-within:border-focus/70',
          (drop.over || chips.refOver) && 'drop-ring',
        )}
      >
        {mention.menu}
        {slash.menu}
        {drop.over && <DropHint />}
        {chips.refOver && <FileRefHint />}
        {chips.viewer}
        {chips.chipMenu}
        <RichInput
          id="task-prompt"
          handle={editor}
          label={t('任务描述')}
          autoFocus={autoFocus}
          value={prompt}
          onChange={chips.onChange}
          onSync={() => {
            mention.sync()
            slash.sync()
          }}
          onKeyDown={(e) => {
            if (slash.onKeyDown(e) || mention.onKeyDown(e)) return true
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              start()
              return true
            }
            return false
          }}
          onPaste={chips.onPaste}
          preview={chips.preview}
          actions={chips.chipActions}
          copyOf={chips.copyOfChip}
          info={chips.chipInfo}
          placeholder={newTaskHint({ standalone, plugin })}
          pad="px-4 pt-4"
          className="max-h-80 min-h-[84px] text-heading leading-relaxed"
        />
        {loading ? (
          // 数据还没到时先占位，不要闪一下「选择项目」「对话」再跳成别的
          <div className="flex items-center gap-2 px-3.5 pt-1 pb-3" aria-hidden>
            {[96, 120, 110].map((w) => (
              <span key={w} className="h-7 animate-pulse rounded-lg bg-field" style={{ width: w }} />
            ))}
            <span className="ml-auto h-8 w-8 rounded-lg bg-accent/40" />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1 px-2.5 pt-1 pb-2.5">
            <AttachMenu
              onFiles={addFiles}
              onMention={mention.start}
              canMention={!!project?.path || (!!standalone && projects.some((p) => p.path))}
              onSession={addReady}
              onWorkflow={canFlow ? (w) => editor.current?.insertChip({ kind: 'workflow', name: w.name }) : undefined}
            />
            <AskToggle value={askUser} onChange={setAskUser} className="h-8 w-8 rounded-lg" />
            <ElementPickButton onPick={chips.addQuote} rootRef={chips.dropRef} className="h-8 w-8 rounded-lg" />
            <SpeechButton onText={(v) => editor.current?.insert(v)} className="h-8 w-8 rounded-lg" />
            {/* 用不用项目设置的 Agent 在新建时决定，对话开始后就不能再改 */}
            {!standalone && project && (
              <button
                type="button"
                role="switch"
                aria-checked={useAgent}
                aria-label={t('使用项目设置的角色')}
                title={agentTitle}
                onClick={() => setUseAgent((v) => !v)}
                className={cn(
                  chip,
                  'w-8 justify-center px-0',
                  useAgent ? 'text-accent-text hover:opacity-80' : 'text-subtle',
                )}
              >
                <Bot className="h-4 w-4 shrink-0" />
              </button>
            )}
            {!standalone && project && useAgent && (
              <ProjectRoleChip agent={agent} onPick={(a) => setProjectRole(a.id)} className={chip} />
            )}
            {standalone && !plugin && chatRoles.length > 0 && (
              <AgentPicker
                scope="chat"
                // 默认的「助手」在「无」那一项、只供引入的「聊天约束」不能当角色：都不列
                exclude={agents.filter((a) => scopeOf(a) === 'chat' && !pickableChatRole(a)).map((a) => a.id)}
                onPick={(a) => setChatRole(a.id)}
                onNone={() => setChatRole('')}
                noneLabel={t('助手（默认）')}
              >
                <button type="button" className={chip} title={t('这个对话用的 Chat 角色，开始后不能再改')}>
                  <Bot className="h-4 w-4 shrink-0" />
                  <span className="max-w-32 truncate">{agent?.name ?? t('助手')}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
                </button>
              </AgentPicker>
            )}
            {isolateSwitch}
            {!standalone && project && (
              <ConvBudgetChip
                value={convBudget}
                onChange={setConvBudget}
                cli={costRun.cli}
                model={costRun.model}
                projectBudget={project.budget}
                chip={chip}
              />
            )}
            {byCli ? (
              // 拆进工具条这一行一起折行：手机宽度下整个选择器换到下一行，不截断（分析稿 U9）
              <ChatModelPicker value={chat} onChange={setChat} className="contents" />
            ) : (
              agentParams.length > 0 && <ParamsChip params={agentParams} values={params} onChange={setParams} />
            )}

            <button
              onClick={start}
              disabled={!canStart}
              aria-label={t('开始执行')}
              title={t('开始执行（Enter）')}
              className="ml-auto grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-lg bg-accent text-on-accent transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.4} />
            </button>
          </div>
        )}
      </div>
      {/* 在哪里执行（项目、独立分支）放在输入框外面左下角，和「怎么执行」分开 */}
      {!loading && !fixed && !standalone && (
        <div className="-mt-2 flex flex-wrap items-center gap-1 px-1">
          {!fixed && !standalone && (
            <Popover>
              <PopoverTrigger className={chip} title={t('在哪个项目里执行')}>
                <FolderGit2 className="h-4 w-4 shrink-0" />
                <span className="truncate">{project?.name ?? t('选择项目')}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
              </PopoverTrigger>
              <PopoverContent className="w-[280px]">
                <div className="max-h-72 overflow-y-auto">
                  {projects.map((p) => (
                    <PopoverClose key={p.id} className={menuItem} onClick={() => setProjectId(p.id)}>
                      <FolderGit2 className="h-4 w-4 shrink-0 text-subtle" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{p.name}</span>
                        <span className="truncate font-mono text-caption text-subtle">{p.path || t('未选择目录')}</span>
                      </span>
                      {p.id === project?.id && <Check className="h-4 w-4 text-accent-text" />}
                    </PopoverClose>
                  ))}
                  {projects.length === 0 && (
                    <p className="px-2.5 py-2 text-xs text-subtle">{t('还没有项目，先在「项目」里添加一个本机目录')}</p>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}
      {busyProject && canIsolate && !isolate && (
        <p className="px-1 text-xs text-subtle">
          {t('这个项目有任务正在执行。两个任务同时改一个目录容易互相覆盖，可以打开「独立分支」分开执行。')}
        </p>
      )}
    </div>
  )
}
