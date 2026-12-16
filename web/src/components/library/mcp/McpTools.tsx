import { useEffect, useState, type ReactNode } from 'react'
import { toast } from '@/lib/toast'
import {
  ArrowRightToLine,
  CircleAlert,
  CircleCheck,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Terminal,
  Trash2,
  Wand2,
  Zap,
} from 'lucide-react'
import { McpServer, type McpEntry, type McpOverview, type McpTestResult } from '@shared/library'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { joinArgs, splitArgs } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Input, Textarea } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { CliTag } from '@/components/library/parts'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import { McpJsonFill } from '@/components/library/McpJsonFill'
import type { McpDraft } from '@shared/mcp-json'
import { isPluginEntry } from '@shared/mcp-library/plugin-entry'

/** 「键=值」一行一个 */
const toLines = (r: Record<string, string>, sep: string) =>
  Object.entries(r)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n')
const fromLines = (s: string, sep: string) =>
  Object.fromEntries(
    s
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf(sep)
        return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + sep.length).trim()]
      }),
  )

/**
 * 你装的 MCP 工具：列表、开关、增删改。面板里装的存面板的库，启动 Agent 时带过去（ADR 0104 三期）；
 * Agent 自己配置里已有的只读，一行一个「移到面板」。图标栏的「MCP 工具」页和设置 →「MCP」→「你装的 MCP」共用
 * （用户 2026-12-06「这个在这个页面也直接列出来」）；frame 决定「添加」按钮和列表放在哪
 */
export function McpTools({ frame }: { frame: (add: ReactNode, body: ReactNode) => ReactNode }) {
  const [data, setData] = useState<McpOverview | null>(null)
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<McpEntry | 'new' | null>(null)
  const [del, setDel] = useState<McpEntry | null>(null)

  useEffect(() => {
    api
      .mcpTools()
      .then(setData)
      .catch((e) => setError((e as Error).message))
  }, [])

  // 正在移到面板的那一条（按钮转圈、不能重复点）
  const [adopting, setAdopting] = useState('')
  const adopt = async (s: McpEntry) => {
    setAdopting(s.name)
    try {
      setData(await api.adoptMcpTool(s.name))
      toast.success(t('已把「{name}」移到面板，启动 Agent 时带上', { name: s.name }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setAdopting('')
    }
  }

  const toggle = async (s: McpEntry, cli: string, on: boolean) => {
    try {
      setData(await api.saveMcpTool(s, on ? [...s.clis, cli] : s.clis.filter((c) => c !== cli)))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return frame(
    <Button onClick={() => setEdit('new')} disabled={!data}>
      <Plus className="h-4 w-4" />
      {t('添加')}
    </Button>,
    <>
      {error ? (
        <p className="text-body text-warning">{t('读取失败：{error}', { error })}</p>
      ) : !data ? (
        <p className="text-body text-subtle">{t('读取中…')}</p>
      ) : !data.servers.length ? (
        <EmptyPanel size="xl">{t('还没有装 MCP 工具，点右上角「添加」。')}</EmptyPanel>
      ) : (
        <Card as="ul" className="flex flex-col divide-y overflow-hidden">
          {data.servers.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              {s.transport === 'http' ? (
                <Globe className="h-4 w-4 shrink-0 text-accent-text" />
              ) : (
                <Terminal className="h-4 w-4 shrink-0 text-accent-text" />
              )}
              <div className="min-w-0 flex-[1_1_240px]">
                <p className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-body">{s.name}</span>
                  {isPluginEntry(s) && (
                    <Badge title={t('插件给面板外的 Agent 接入时写的，在设置 →「MCP」里那个插件的页上管理')}>
                      {t('插件接入')}
                    </Badge>
                  )}
                  {s.own && (
                    <Badge title={t('在这个 Agent 自己的配置文件里，你在终端里用它时也会加载。面板只看不改')}>
                      {t('Agent 自己的配置')}
                    </Badge>
                  )}
                  {s.activation === 'project' && (
                    <Badge tone="accent" title={t('只在项目设置「能力」里打开了它的项目里交给 Agent')}>
                      {t('按项目生效')}
                    </Badge>
                  )}
                </p>
                <p className="truncate font-mono text-footnote text-muted" title={summary(s)}>
                  {summary(s)}
                </p>
                <ScopeNote entry={s} data={data} />
              </div>
              {s.own ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    {s.clis.map((id) => (
                      <CliTag
                        key={id}
                        id={id}
                        name={data.clis.find((c) => c.id === id)?.name ?? id}
                        className="border-0 bg-transparent px-0"
                      />
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!!adopting}
                    title={t('存进面板的库，以后启动 Agent 时带上；能这样带的 Agent 配置里的那一份会删掉')}
                    onClick={() => void adopt(s)}
                  >
                    {adopting === s.name ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowRightToLine className="h-3.5 w-3.5" />
                    )}
                    {t('移到面板')}
                  </Button>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    {data.clis.map((c) => (
                      <label key={c.id} className="flex cursor-pointer items-center gap-2 text-footnote text-muted">
                        <Switch
                          checked={s.clis.includes(c.id)}
                          onCheckedChange={(on) => void toggle(s, c.id, on)}
                          aria-label={t('在 {cli} 里启用', { cli: c.name })}
                        />
                        <CliTag id={c.id} name={c.name} className="border-0 bg-transparent px-0" />
                      </label>
                    ))}
                  </div>
                  <span className="flex items-center gap-0.5">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('编辑')}
                      title={t('编辑')}
                      onClick={() => setEdit(s)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('删除')}
                      title={t('删除')}
                      onClick={() => setDel(s)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </span>
                </>
              )}
            </li>
          ))}
        </Card>
      )}
      {data && (
        <p className="text-footnote leading-relaxed text-subtle">
          {t('在面板里装的存在面板里，启动 Agent 时带过去，不写进 Agent 自己的配置。')}
          {!!data.clis.filter((c) => !c.perProject).length &&
            t('{names} 没有这样带的办法，交给它的会写进它自己的配置。', {
              names: data.clis
                .filter((c) => !c.perProject)
                .map((c) => c.name)
                .join(t('、')),
            })}
          {t('各 Agent 自己的配置文件：')}
          {data.clis.map((c) => `${c.name} ${c.file}`).join('；')}
        </p>
      )}

      {data && edit && (
        <EditDialog
          entry={edit === 'new' ? undefined : edit}
          data={data}
          onClose={() => setEdit(null)}
          onSaved={(d) => {
            setData(d)
            setEdit(null)
          }}
        />
      )}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={t('删除「{name}」？', { name: del?.name ?? '' })}
        description={t('会从面板的 MCP 库里删掉它，从下一轮对话起不再带上；写进了 Agent 自己配置的那几份也一起移除。')}
        onConfirm={async () => {
          try {
            setData(await api.deleteMcpTool(del!.name))
            setDel(null)
          } catch (e) {
            toast.error((e as Error).message)
          }
        }}
      />
    </>,
  )
}

/** 面板库里的条目做不到「只在启动时带」的地方：退回写进配置的 Agent、用户自己在 Agent 里另配的同名工具 */
function ScopeNote({ entry, data }: { entry: McpEntry; data: McpOverview }) {
  const names = (ids: string[] = []) => ids.map((id) => data.clis.find((c) => c.id === id)?.name ?? id).join(t('、'))
  const fallback = names(entry.fallback)
  const own = names(entry.ownIn)
  if (!fallback && !own) return null
  return (
    <p className="mt-0.5 flex items-start gap-1 text-footnote text-warning">
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        {fallback &&
          t('{names} 没有启动时带的办法，写进了它自己的配置：所有项目都会加载，你在终端里用它时也会。', {
            names: fallback,
          })}
        {own &&
          t('{names} 的全局配置里还有一份不一样的同名工具（多半是在 Agent 里自己加的），面板没动它。', { names: own })}
      </span>
    </p>
  )
}

const summary = (s: McpServer) => (s.transport === 'http' ? s.url : `${s.command} ${joinArgs(s.args)}`.trim())

function EditDialog({
  entry,
  data,
  onClose,
  onSaved,
}: {
  entry?: McpEntry
  data: McpOverview
  onClose: () => void
  onSaved: (d: McpOverview) => void
}) {
  const [name, setName] = useState(entry?.name ?? '')
  const [transport, setTransport] = useState<'stdio' | 'http'>(entry?.transport ?? 'stdio')
  const [command, setCommand] = useState(entry?.command ?? '')
  const [args, setArgs] = useState(joinArgs(entry?.args ?? []))
  const [env, setEnv] = useState(toLines(entry?.env ?? {}, '='))
  const [url, setUrl] = useState(entry?.url ?? '')
  const [headers, setHeaders] = useState(toLines(entry?.headers ?? {}, ': '))
  const [clis, setClis] = useState<string[]>(entry?.clis ?? data.clis.map((c) => c.id))
  const [activation, setActivation] = useState<'global' | 'project'>(entry?.activation ?? 'global')
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<McpTestResult | 'running' | null>(null)
  // 让 AI 排查时带去的当前配置和报错（打开那一刻的快照）
  const [ai, setAi] = useState<Record<string, string> | null>(null)

  const server = (): McpServer => ({
    name,
    transport,
    command: command.trim(),
    args: splitArgs(args),
    env: fromLines(env, '='),
    url: url.trim(),
    headers: fromLines(headers, ':'),
  })
  // 粘贴 JSON 分析出来的配置：编辑已有工具时名字不能改，只换其余各项
  const fillFrom = (d: McpDraft) => {
    if (!entry && d.name) setName(d.name)
    setTransport(d.transport)
    setCommand(d.command)
    setArgs(joinArgs(d.args))
    setEnv(toLines(d.env, '='))
    setUrl(d.url)
    setHeaders(toLines(d.headers, ': '))
    setTest(null)
  }
  const valid =
    /^[A-Za-z0-9][\w-]*$/.test(name) && (transport === 'stdio' ? !!command.trim() : /^https?:\/\//.test(url.trim()))
  const taken = !entry && data.servers.some((s) => s.name === name)

  const runTest = async () => {
    setTest('running')
    try {
      setTest(await api.testMcpTool(server()))
    } catch (e) {
      setTest({ ok: false, error: (e as Error).message, tools: [] })
    }
  }
  const save = async () => {
    setBusy(true)
    try {
      onSaved(await api.saveMcpTool(server(), clis, { activation, ...(entry && { previous: entry }) }))
    } catch (e) {
      toast.error((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={entry ? t('编辑 MCP 工具') : t('添加 MCP 工具')}
      footer={
        <>
          <Button variant="secondary" onClick={runTest} disabled={!valid || test === 'running'}>
            {test === 'running' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
            {t('测试连接')}
          </Button>
          <span className="flex-1 text-footnote text-warning">{taken ? t('已经有同名的工具了') : ''}</span>
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button onClick={save} disabled={!valid || taken || busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('保存')}
          </Button>
        </>
      }
    >
      <McpJsonFill onFill={fillFrom} />
      <label className="flex flex-col gap-1.5">
        <span className="text-body font-medium">{t('名字')}</span>
        <Input
          value={name}
          disabled={!!entry}
          onChange={(e) => setName(e.target.value.trim())}
          placeholder="github"
          className="font-mono"
        />
        <span className="text-footnote text-subtle">
          {name && !/^[A-Za-z0-9][\w-]*$/.test(name) ? t('工具名只能用字母、数字、- 和 _') : t('创建后不能改名')}
        </span>
      </label>
      <Segmented
        label={t('连接方式')}
        value={transport}
        onChange={(v) => {
          setTransport(v)
          setTest(null)
        }}
        options={[
          { id: 'stdio', label: t('本地命令') },
          { id: 'http', label: t('远程地址') },
        ]}
      />
      {transport === 'stdio' ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium">{t('启动命令')}</span>
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="npx"
              className="font-mono"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium">{t('参数')}</span>
            <Input
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              placeholder="-y @modelcontextprotocol/server-filesystem ~/projects"
              className="font-mono"
            />
            <span className="text-footnote text-subtle">{t('用空格分开，含空格的参数加引号')}</span>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium">{t('环境变量')}</span>
            <Textarea
              rows={3}
              value={env}
              onChange={(e) => setEnv(e.target.value)}
              placeholder="API_KEY=..."
              spellCheck={false}
              className="font-mono text-footnote"
            />
            <span className="text-footnote text-subtle">{t('一行一个，写成 名字=值')}</span>
          </label>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium">{t('地址')}</span>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/mcp"
              className="font-mono"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium">{t('请求头')}</span>
            <Textarea
              rows={3}
              value={headers}
              onChange={(e) => setHeaders(e.target.value)}
              placeholder="Authorization: Bearer ..."
              spellCheck={false}
              className="font-mono text-footnote"
            />
            <span className="text-footnote text-subtle">{t('一行一个，写成 名字: 值')}</span>
          </label>
        </>
      )}
      <div className="flex flex-col gap-1.5">
        <Segmented
          label={t('生效范围')}
          value={activation}
          onChange={setActivation}
          options={[
            { id: 'global', label: t('全局') },
            { id: 'project', label: t('按项目生效') },
          ]}
        />
        <span className="text-footnote text-subtle">
          {activation === 'global'
            ? t('面板里所有项目的对话都带上，不写进 Agent 自己的配置。')
            : t('只在项目设置「能力」里打开了它的项目里，每轮对话交给 Agent。')}
          {!!data.clis.filter((c) => !c.perProject && clis.includes(c.id)).length &&
            t('{names} 没有启动时带的办法，对它仍写进它自己的配置。', {
              names: data.clis
                .filter((c) => !c.perProject && clis.includes(c.id))
                .map((c) => c.name)
                .join(t('、')),
            })}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-body font-medium">{t('交给哪些 Agent')}</span>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {data.clis.map((c) => (
            <Checkbox
              key={c.id}
              checked={clis.includes(c.id)}
              onChange={(v) => setClis((p) => (v ? [...p, c.id] : p.filter((x) => x !== c.id)))}
              label={c.name}
            />
          ))}
        </div>
      </div>
      {ai && (
        <AssistDialog
          open
          onOpenChange={(o) => !o && setAi(null)}
          kind="mcp"
          title={name}
          subject={ai}
          autoStart={t('帮我排查这个工具为什么连不上，找到原因并修复配置。')}
          onApply={(p) => {
            if (p.kind !== 'mcp') return
            const v = p.server
            setTransport(v.transport)
            setCommand(v.command)
            setArgs(joinArgs(v.args))
            setEnv(toLines(v.env, '='))
            setUrl(v.url)
            setHeaders(toLines(v.headers, ': '))
            setTest(null)
            toast.success(t('已填入修复后的配置，可以再点「测试连接」确认'))
          }}
        />
      )}
      {test && test !== 'running' && (
        <div className={`rounded-lg px-3 py-2.5 text-footnote ${test.ok ? 'bg-success/8' : 'bg-warning/8'}`}>
          <p className="flex items-center gap-1.5 font-medium">
            {test.ok ? (
              <CircleCheck className="h-4 w-4 text-success" />
            ) : (
              <CircleAlert className="h-4 w-4 text-warning" />
            )}
            {test.ok
              ? t('连接成功，{n} 个工具', { n: test.tools.length })
              : t('连接失败：{error}', { error: test.error ?? '' })}
          </p>
          {!test.ok && (
            <Button
              size="sm"
              variant="secondary"
              className="mt-2"
              onClick={() =>
                setAi({
                  name,
                  server: JSON.stringify(server(), null, 2),
                  error: test.error ?? '',
                  clis: clis.map((id) => data.clis.find((c) => c.id === id)?.name ?? id).join('、'),
                })
              }
            >
              <Wand2 className="h-3.5 w-3.5 text-accent-text" />
              {t('用 AI 排查修复')}
            </Button>
          )}
          {!!test.tools.length && (
            <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto">
              {test.tools.map((x) => (
                <li key={x.name} className="flex gap-2">
                  <span className="shrink-0 font-mono">{x.name}</span>
                  <span className="line-clamp-1 text-muted">{x.description}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}
