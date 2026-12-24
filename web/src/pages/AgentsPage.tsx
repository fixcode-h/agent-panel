import { local } from '@/lib/prefs'
import { useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/toast'
import { Bot, Copy, Download, LayoutTemplate, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react'
import { isCoreAgent, isHelperAgent, listableAgents } from '@shared/builtin/core'
import { type Agent, type AgentInput, type Category, roleLayerDefaults } from '@shared/schema'
import { roleKind } from '@shared/agents/role'
import { scopeOf } from '@shared/conv-mode'
import { unfolded } from '@shared/builtin/folded'
import { api } from '@/lib/api'
import { useData, useNav } from '@/lib/data'
import { cliColor, shortVersion } from '@/lib/cli-style'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusDot } from '@/components/ui/badge'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/menu'
import { GroupHeader, ListEmpty, ListGroup, ListItem, ListPane } from '@/components/layout/ListPane'
import { DetailEmpty } from '@/components/layout/Detail'
import { FoldedGroup, unfoldItem, UnfoldMenuItem } from '@/components/layout/FoldedGroup'
import { AgentAvatar } from '@/components/agents/AgentAvatar'
import { AgentDetail } from '@/components/agents/AgentDetail'
import { CategoryHeader } from '@/components/agents/CategoryHeader'
import { TagFilter, TagList } from '@/components/tags/Tags'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import { exportAgent } from '@/lib/transfer'
import { useShareImport } from '@/lib/useShareImport'
import { ImportConflictDialog } from '@/components/share/ImportConflictDialog'
import { BuiltinAgentsDialog } from '@/components/agents/BuiltinAgentsDialog'
import { useAgentView } from '@/lib/agent-view'
import { layerOf, ROLE_LAYERS, RoleLayerTabs, type RoleLayer } from '@/components/agents/RoleLayerTabs'
import { plainCli } from '@/lib/models/chat-run'
import { tiersOn } from '@shared/providers/tiers'
import { cliToEnable } from '@/components/layout/NoCliBanner'
import { t } from '@shared/i18n'

/** 「必备」分组的 id，和用户分类的 id 不会冲突 */
const CORE_GROUP = '#core'
/** 「未分类」分组的 id：列表里这一组的分类 id 是空串，折叠状态要一个稳定的名字 */
const UNCATEGORIZED_GROUP = '#uncategorized'

/** 收起的分组记在本机：切走页面再回来还是收着的那些，默认全部展开 */
const COLLAPSED_KEY = 'agents.collapsed'
function readCollapsed(): string[] {
  try {
    const v = JSON.parse(local.get(COLLAPSED_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function AgentsPage() {
  const { cliName, cliOf, modelOf } = useAgentView()
  const { loading, agents, categories: allCategories, tags, clis, settings, setAgents, refreshClis } = useData()
  const categories = allCategories.filter((c) => c.scope !== 'workflow')
  const [tag, setTag] = useState('')
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed)
  const { route, go, openSettings } = useNav()
  const [query, setQuery] = useState('')
  const [checking, setChecking] = useState(false)
  const [assist, setAssist] = useState(false)
  const [builtin, setBuiltin] = useState(false)
  const [rev, setRev] = useState(0)
  // 列表右键「删除」：先选中那个 Agent，再让详情页弹出删除确认（确认框和被引用的检查都在详情页里）
  const [delReq, setDelReq] = useState<{ id: string; at: number }>()
  // 导入角色分享包：格式和指纹在 importShare 里校验，同名时弹「覆盖 / 另存为副本」
  const file = useRef<HTMLInputElement>(null)
  const share = useShareImport('agent', (r) => {
    void api.agents().then(setAgents)
    setQuery('')
    go({ page: 'agents', id: r.id })
    toast.success(t('已导入角色「{name}」', { name: r.name }))
  })

  const defId = settings ? plainCli(settings) : clis.find((c) => c.isDefault)?.id
  const defStatus = clis.find((c) => c.id === defId && c.enabled)

  // 「子任务」是子任务机制默认用的角色，不作为可选角色展示：列表、分组、计数、标签筛选都不算它
  const listed = listableAgents(agents)
  const helperId = agents.find(isHelperAgent)?.id

  // 高级角色、基本角色、Chat 角色分三页：打开某个角色时停在它那一页，没指定时先看高级角色
  const routed = listed.find((a) => a.id === route.id)
  const [layer, setLayer] = useState<RoleLayer>(() => (routed ? layerOf(routed) : 'advanced'))
  const inLayer = (a: Agent, l: RoleLayer = layer) => layerOf(a) === l
  // 没指定打开哪个时先挑没收起的，免得详情开着、列表里却看不到它
  const pickFirst = (ok: (a: Agent) => boolean) => unfolded(listed).find(ok) ?? listed.find(ok)
  const selected = routed ?? pickFirst((a) => inLayer(a)) ?? listed[0]
  const selectedLayer = selected ? layerOf(selected) : undefined
  // 选中的角色换了层（跳转过来的、新建的、在详情里改了角色层的）：分页跟过去，不然列表里看不到它
  useEffect(() => {
    if (selectedLayer) setLayer(selectedLayer)
    // 选中换了角色也要跟（停在空的另一页时跳到同层的另一个角色，层没变但要切回去），所以依赖带上 id
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selectedLayer])
  // 旧链接、浏览器历史或者 API 存的地址可能指向「子任务」：跳到第一个可编辑的角色，并说明为什么打不开
  useEffect(() => {
    if (loading || !helperId || route.id !== helperId) return
    toast.info(t('「子任务」是子任务运行时的默认角色，不能修改或删除'))
    go({ page: 'agents', id: listableAgents(agents)[0]?.id ?? '' })
    // 只在地址指向「子任务」时跑一次；go、agents 每次渲染都是新的，不放进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, helperId, route.id])
  useEffect(() => {
    if (!loading && selected && route.id !== selected.id) go({ page: 'agents', id: selected.id })
    // 地址里的 id 不存在（例如已删除）时也要换成第一个；go 每次渲染都是新的，不放进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, selected?.id, route.id])

  const q = query.trim().toLowerCase()
  const tagNames = (ids: string[]) => ids.map((id) => tags.find((x) => x.id === id)?.name ?? '').join(' ')
  const match = (a: Agent) =>
    (!tag || a.tags.includes(tag)) &&
    (!q || `${a.name}${a.description}${modelOf(a)}${tagNames(a.tags)}`.toLowerCase().includes(q))
  // 每页的条数按筛选后的算：搜索时一眼看出别的页有没有命中
  const counts = Object.fromEntries(
    ROLE_LAYERS.map((l) => [l, listed.filter((a) => inLayer(a, l) && match(a)).length]),
  ) as Record<RoleLayer, number>
  const matched = listed.filter((a) => inLayer(a) && match(a))
  const shown = unfolded(matched)
  const foldedList = matched.filter((a) => a.folded)
  // 搜索、按标签筛选时这一页一个都没命中、别的页有：直接翻过去，别让人以为没搜到
  const other = ROLE_LAYERS.find((l) => l !== layer && counts[l] > 0) ?? layer
  const flip = (!!q || !!tag) && !counts[layer] && other !== layer
  useEffect(() => {
    if (flip) setLayer(other)
  }, [flip, other])
  const coreCats = new Set(listed.filter(isCoreAgent).map((a) => a.categoryId))
  // 分类分组（当前这一页里）：必备角色单独一组，然后是用户的分类和未分类
  const categoryGroups = [
    // 必备角色也单独成组：它们的分类由面板维护，放在用户的分类里反而像是能挪走
    { category: null as Category | null, id: CORE_GROUP, items: shown.filter(isCoreAgent) },
    ...[
      ...categories
        .filter((c) => !coreCats.has(c.id) || listed.some((a) => a.categoryId === c.id && !isCoreAgent(a)))
        .map((c) => ({ category: c as Category | null, id: c.id })),
      { category: null, id: '' },
    ].map((g) => ({
      ...g,
      items: shown.filter((a) => !isCoreAgent(a) && a.categoryId === g.id),
    })),
  ]
    // 没有角色的分类不显示，空着只占位置
    .filter((g) => g.items.length)

  // 搜索或标签筛选时一律展开：命中的角色藏在收起的组里等于没搜到
  const filtering = !!q || !!tag
  const groupKey = (id: string) => id || UNCATEGORIZED_GROUP
  const isCollapsed = (key: string) => !filtering && collapsed.includes(key)
  const toggleGroup = (key: string) =>
    setCollapsed((ids) => (ids.includes(key) ? ids.filter((x) => x !== key) : [...ids, key]))
  const expandGroup = (key: string) => setCollapsed((ids) => ids.filter((x) => x !== key))
  useEffect(() => {
    try {
      local.set(COLLAPSED_KEY, JSON.stringify(collapsed))
    } catch {
      // 隐私模式禁用本地存储时只是不记住，不影响折叠
    }
  }, [collapsed])

  // Chat 角色默认引入「聊天约束」、Agent 角色默认引入「通用约束」（内置角色的同一套常驻规则，ADR 0038）
  const rulesOf = (scope: 'agent' | 'chat') =>
    agents.filter((a) => a.origin === (scope === 'chat' ? 'builtin:chat-rules' : 'builtin:rules')).map((a) => a.id)
  const create = async (input: Partial<AgentInput> = {}) => {
    try {
      const a = await api.createAgent({
        name: t('新角色'),
        // 在哪一页点的新建就建哪一层、哪一类：高级角色页新建的直接能挂能力，Chat 角色页新建的是 Chat 角色（建好不能改类别）
        kind: layer === 'chat' ? 'advanced' : layer,
        scope: layer === 'chat' ? 'chat' : 'agent',
        description: '',
        cli: '',
        model: '@medium',
        effort: '',
        categoryId: selected?.categoryId ?? '',
        icon: 'bot',
        instructions: '',
        permission: '',
        extraArgs: [],
        enabled: true,
        common: false,
        canDelegate: false,
        canPlan: false,
        runIn: 'any',
        ...roleLayerDefaults(),
        capsSet: true,
        includes: layer === 'chat' ? rulesOf('chat') : [],
        params: [],
        skills: [],
        starters: [],
        tags: [],
        ...input,
        // 新建、复制出来的都直接在列表里，不跟着原来那个收起
        folded: undefined,
        // 副本不再算内置的，免得添加内置工作流时被当成那个内置 Agent
        origin: '',
      })
      setAgents((as) => [...as, a])
      setQuery('')
      go({ page: 'agents', id: a.id })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const duplicate = (a: Agent) => {
    // 复制出来的是自己的，不再算内置的（不然再加内置工作流时会被当成已有的复用）
    const { id, createdAt, updatedAt, origin, ...rest } = a
    create({ ...rest, name: t('{name} 副本', { name: a.name }) })
  }
  // 类别建好不能改：要换就复制一份成另一类（Agent 角色可能已经被挂载、写进工作流、设成项目默认，直接改会让这些引用失效）。
  // Chat 角色的能力字段（挂载、分派、通用）由服务端归零，引入换成另一类的常驻规则
  const duplicateAs = (a: Agent) => {
    const { id, createdAt, updatedAt, origin, ...rest } = a
    const scope = scopeOf(a) === 'chat' ? 'agent' : 'chat'
    // 名字加上类别（和「复制一份」加「副本」一样）：同名的两类角色会让按名字点角色的地方（spawn_agents、create_conversation）认错
    const name = scope === 'chat' ? t('{name}（Chat）', { name: a.name }) : t('{name}（Agent）', { name: a.name })
    create({
      ...rest,
      name,
      scope,
      kind: scope === 'chat' ? 'advanced' : roleKind(a),
      includes: rulesOf(scope),
      mounts: [],
    })
  }

  // 详情里开着的可能是同一个：重新载入，不然它的草稿下次保存又把收起写回去
  const unfold = (a: Agent) =>
    unfoldItem(a, api.updateAgent, (saved) => {
      setAgents((as) => as.map((x) => (x.id === saved.id ? saved : x)))
      setRev((r) => r + 1)
    })

  const recheck = async () => {
    setChecking(true)
    await refreshClis()
      .catch((e) => toast.error(t('检测失败：{error}', { error: (e as Error).message })))
      .finally(() => setChecking(false))
  }

  // 列表右边只标不正常的状态（停用、Agent 不可用）：每行都挂「就绪」只是重复，反而看不出哪行有问题
  const status = (a: Agent) => {
    const c = clis.find((x) => x.id === cliOf(a))
    if (!a.enabled) return <StatusDot compact tone="muted" label={t('已停用')} />
    if (!c?.installed || !c.enabled) return <StatusDot compact tone="warning" label={t('Agent 不可用')} />
    return null
  }

  // 列表的一行：分组只决定它在哪一节里出现
  const row = (a: Agent) => (
    <ListItem
      key={a.id}
      compact
      selected={a.id === selected?.id}
      onClick={() => go({ page: 'agents', id: a.id })}
      leading={<AgentAvatar icon={a.icon} cli={a.cli} model={a.model} size="sm" dim={!a.enabled} />}
      title={a.name}
      monoSubtitle={false}
      // 第二行写它干什么（简介）：运行配置的「Claude（默认）· 高档 · claude-op…」在窄栏里总被截断，看不出区别；
      // 没写简介时才退回运行配置
      subtitle={a.description || `${cliName(a)} · ${modelOf(a)}`}
      tags={a.tags.length ? <TagList ids={a.tags} /> : undefined}
      trailing={status(a) && <span className="shrink-0">{status(a)}</span>}
      menu={
        <>
          {a.folded && <UnfoldMenuItem onUnfold={() => unfold(a)} />}
          <ContextMenuItem onSelect={() => duplicate(a)}>
            <Copy className="h-4 w-4" />
            {t('复制一份')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => duplicateAs(a)}>
            <Copy className="h-4 w-4" />
            {scopeOf(a) === 'chat' ? t('复制为 Agent 角色') : t('复制为 Chat 角色')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => exportAgent(a)}>
            <Download className="h-4 w-4" />
            {t('导出分享包')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            danger
            disabled={isCoreAgent(a)}
            onSelect={() => {
              go({ page: 'agents', id: a.id })
              setDelReq({ id: a.id, at: Date.now() })
            }}
          >
            <Trash2 className="h-4 w-4" />
            {t('删除')}
          </ContextMenuItem>
        </>
      }
    />
  )

  return (
    <>
      <ListPane
        title={t('角色')}
        count={listed.length}
        onNew={() => create()}
        // 新建、AI 创建、从内置添加、导入收进一个「＋」菜单：原来四个图标按钮并排，看不出各是什么
        newMenu={[
          { label: t('新建角色'), icon: Plus, onSelect: () => create() },
          {
            label: t('AI 创建角色'),
            icon: Sparkles,
            hint: t('描述需求，让本机 Agent 生成角色'),
            onSelect: () => setAssist(true),
          },
          { label: t('添加内置角色'), icon: LayoutTemplate, onSelect: () => setBuiltin(true), separated: true },
          {
            label: t('导入角色文件'),
            icon: Upload,
            hint: t('导入角色文件（分享包）'),
            onSelect: () => file.current?.click(),
          },
        ]}
        // 角色数量多、要一眼扫完：列表行比工作流 / 技能页更紧凑
        compact
        extra={<input ref={file} type="file" accept=".json,application/json" hidden onChange={share.onFile} />}
        query={query}
        onQuery={setQuery}
        placeholder={t('搜索名称、简介、模型或标签')}
        tabs={
          <RoleLayerTabs
            value={layer}
            counts={counts}
            onChange={(l) => {
              setLayer(l)
              // 切页时选中这一页的第一个，详情和列表对得上
              const first = pickFirst((a) => inLayer(a, l) && match(a)) ?? pickFirst((a) => inLayer(a, l))
              if (first) go({ page: 'agents', id: first.id })
            }}
          />
        }
        footer={
          <div className="flex flex-col gap-2">
            <div className="flex items-center text-xs text-subtle">
              {/* 设了三档以后设置里的「默认 Agent」用不到，这里显示的是没指定模型时实际由谁跑 */}
              {settings && tiersOn(settings.tiers) ? t('现在由谁跑') : t('默认 Agent')}
              <button
                onClick={recheck}
                disabled={checking}
                className="ml-auto flex cursor-pointer items-center gap-1 text-accent-text"
              >
                <RefreshCw className={cn('h-3 w-3', checking && 'animate-spin')} />
                {t('重新检测')}
              </button>
            </div>
            {/* 只列默认 CLI：Agent 不指定 CLI 时用它，工作流节点也固定用它；完整列表和切换默认在设置里 */}
            {defStatus ? (
              <div className="flex items-center gap-2 text-body" title={defStatus.version}>
                <span className="h-2 w-2 rounded-[2px]" style={{ background: cliColor(defStatus.id) }} />
                {defStatus.name}
                <span className={cn('ml-auto text-xs', defStatus.installed ? 'text-success' : 'text-subtle')}>
                  {defStatus.installed
                    ? t('可用 · {version}', { version: shortVersion(defStatus.version) })
                    : t('未安装')}
                </span>
              </div>
            ) : (
              clis.length > 0 && (
                <Button
                  variant="link"
                  onClick={() => openSettings(`cli:${cliToEnable(clis, settings).id}`)}
                  className="text-body"
                >
                  {t('还没有启用 Agent，去设置里启用')}
                </Button>
              )
            )}
          </div>
        }
      >
        <TagFilter value={tag} onChange={setTag} used={[...new Set(listed.flatMap((a) => a.tags))]} />
        {categoryGroups.map((g) => {
          const key = groupKey(g.id)
          const name = g.category ? g.category.name : g.id === CORE_GROUP ? t('必备') : t('未分类')
          return (
            <ListGroup
              key={g.id || 'none'}
              groupId={key}
              label={name}
              collapsed={isCollapsed(key)}
              header={
                g.category ? (
                  <CategoryHeader
                    compact
                    category={g.category}
                    count={g.items.length}
                    collapsed={isCollapsed(key)}
                    // 筛选时组头退回纯标题：这时它恒为展开，点了没有可见效果，却会改掉持久化的折叠状态
                    onToggle={filtering ? undefined : () => toggleGroup(key)}
                    onAdd={() => {
                      // 在这个分类里新建：先展开，不然新建完角色藏在收起的组里看不见
                      expandGroup(key)
                      create({ categoryId: g.id })
                    }}
                  />
                ) : (
                  <GroupHeader
                    compact
                    label={name}
                    count={g.items.length}
                    collapsed={isCollapsed(key)}
                    // 筛选时同样退回纯标题，避免点了没反应却改掉持久化的折叠状态
                    onToggle={filtering ? undefined : () => toggleGroup(key)}
                  />
                )
              }
            >
              {g.items.map((a) => row(a))}
            </ListGroup>
          )
        })}
        <FoldedGroup id="agents" compact count={foldedList.length} filtering={filtering}>
          {foldedList.map((a) => row(a))}
        </FoldedGroup>
        {!loading && listed.length > 0 && categoryGroups.length === 0 && !foldedList.length && (
          <ListEmpty>
            {filtering
              ? t('没有匹配的角色')
              : layer === 'advanced'
                ? t('还没有高级角色')
                : layer === 'basic'
                  ? t('还没有基本角色')
                  : t('还没有 Chat 角色')}
          </ListEmpty>
        )}
        {/* 只有必备角色时（自带工作流和它们的角色都被删掉了）提示可以添加内置的 */}
        {!loading && !query && !tag && listed.every(isCoreAgent) && (
          <ListEmpty>
            <p>{t('还可以添加整理好的内置角色')}</p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => setBuiltin(true)}>
              <LayoutTemplate className="h-4 w-4" />
              {t('添加内置角色')}
            </Button>
          </ListEmpty>
        )}
      </ListPane>

      {selected ? (
        <AgentDetail
          key={`${selected.id}:${rev}`}
          agent={selected}
          onOptimized={() => setRev((r) => r + 1)}
          onDuplicate={() => duplicate(selected)}
          onDuplicateAs={() => duplicateAs(selected)}
          deleteSignal={delReq?.id === selected.id ? delReq.at : 0}
          onDeleted={() => go({ page: 'agents' })}
        />
      ) : (
        !loading && (
          <DetailEmpty icon={<Bot className="h-6 w-6" />} title={t('创建第一个角色')}>
            <p>{t('角色是「Agent + 模型 + 角色设定」的组合，可以按分类整理，之后在工作流里组队使用。')}</p>
            <Button className="mt-5" onClick={() => create()}>
              <Plus className="h-4 w-4" />
              {t('新建角色')}
            </Button>
          </DetailEmpty>
        )
      )}
      <BuiltinAgentsDialog open={builtin} onOpenChange={setBuiltin} onAdded={(a) => go({ page: 'agents', id: a.id })} />
      <AssistDialog
        open={assist}
        onOpenChange={setAssist}
        kind="agent"
        subject={layer === 'chat' ? { scope: 'chat' } : undefined}
        onApplied={({ agent }) => {
          setQuery('')
          if (agent) go({ page: 'agents', id: agent.id })
        }}
      />
      <ImportConflictDialog conflict={share.conflict} onPick={share.pick} onClose={share.close} />
    </>
  )
}
