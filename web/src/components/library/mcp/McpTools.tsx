import { useEffect, useState, type ReactNode } from 'react'
import { toast } from '@/lib/toast'
import { ArrowRightToLine, CircleAlert, Globe, Loader2, Pencil, Plus, Terminal, Trash2 } from 'lucide-react'
import type { McpEntry, McpOverview } from '@shared/library'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { CliTag } from '@/components/library/parts'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import { isPluginEntry } from '@shared/mcp-library/plugin-entry'
import { McpEntryDialog, type McpDiagnose } from './McpEntryDialog'
import { mcpSummary } from './mcp-form'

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
      setData(await api.saveMcpTool('update', s, on ? [...s.clis, cli] : s.clis.filter((c) => c !== cli)))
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
                <p className="truncate font-mono text-footnote text-muted" title={mcpSummary(s)}>
                  {mcpSummary(s)}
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

/** 「MCP 工具」页的编辑弹窗：比共用的多一项「生效范围」，AI 排查在弹窗上面直接聊、修好了填回来 */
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
  const [activation, setActivation] = useState<'global' | 'project'>(entry?.activation ?? 'global')
  // 让 AI 排查时带去的当前配置和报错（打开那一刻的快照）
  const [ai, setAi] = useState<McpDiagnose | null>(null)
  const nameOf = (id: string) => data.clis.find((c) => c.id === id)?.name ?? id

  return (
    <McpEntryDialog
      entry={entry}
      data={data}
      clisLabel={t('交给哪些 Agent')}
      test={api.testMcpTool}
      save={async (server, clis) =>
        onSaved(
          await api.saveMcpTool(entry ? 'update' : 'create', server, clis, {
            activation,
            ...(entry && { previous: entry }),
          }),
        )
      }
      onDiagnose={setAi}
      onClose={onClose}
      scope={(clis) => {
        const written = data.clis.filter((c) => !c.perProject && clis.includes(c.id))
        return (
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
              {!!written.length &&
                t('{names} 没有启动时带的办法，对它仍写进它自己的配置。', {
                  names: written.map((c) => c.name).join(t('、')),
                })}
            </span>
          </div>
        )
      }}
    >
      {ai && (
        <AssistDialog
          open
          onOpenChange={(o) => !o && setAi(null)}
          kind="mcp"
          title={ai.server.name}
          subject={{
            name: ai.server.name,
            server: JSON.stringify(ai.server, null, 2),
            error: ai.error,
            clis: ai.clis.map(nameOf).join('、'),
          }}
          autoStart={t('帮我排查这个工具为什么连不上，找到原因并修复配置。')}
          onApply={(p) => {
            if (p.kind !== 'mcp') return
            ai.fill(p.server)
            toast.success(t('已填入修复后的配置，可以再点「测试连接」确认'))
          }}
        />
      )}
    </McpEntryDialog>
  )
}
