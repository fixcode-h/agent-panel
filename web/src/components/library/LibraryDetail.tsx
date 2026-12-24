import { useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/toast'
import { Loader2, Save, Sparkles, Terminal, Trash2, Undo2 } from 'lucide-react'
import type { LibraryCli, LibraryEntry, LibraryEntryContent, LibraryFile, LibraryItem } from '@shared/library'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { MenuItem } from '@/components/ui/menu'
import { DetailHeader } from '@/components/layout/Detail'
import { ALL_AGENTS } from '@shared/commands'
import { skillItemId } from '@shared/mounts/items'
import { useOpenMounts } from '@/lib/mounts/open'
import { cn } from '@/lib/utils'
import { SkillFiles, type FilesApi } from '@/components/library/SkillFiles'
import { SkillBrowser } from '@/components/library/SkillBrowser'
import { AgentCopyNotice, CopyWhere } from '@/components/library/CopyWhere'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import type { ConfigFinding } from '@shared/config-scan'
import { ScanFindings } from '@/components/ui/scan-findings'
import { configScanApi } from '@/lib/api-config-scan'
import { activationIn, SkillActivation } from '@/components/library/SkillActivation'

/** 主文件编辑框的 id：文件树里的 SKILL.md 点一下滚到这里 */
const MAIN_EDITOR_ID = 'library-main-editor'

/**
 * 文件树的数据来源收在这里：后端给了 tree 就用它（已排好序），
 * 只有旧的扁平 files 时按文件造条目，老版本后端也能看到结构、不会一片空白。
 */
function entriesOf(f: LibraryFile): LibraryEntry[] {
  if (f.tree?.entries.length) return f.tree.entries
  return (f.files ?? []).map((path) => ({ path, type: 'file' as const }))
}

/**
 * 技能 / 命令的详情页：头部（这一份在哪、路径、操作）+ 正文编辑 + 文件结构（只有 Skill 有）。
 * 用户 2026-10-27 要求把原来的弹窗改成右详情页，能像 Superpowers 那样管理一个技能下的多个文件。
 * 面板里的那份能改；各 Agent 自己目录里的只读（ADR 0104 三期），要改先「移到面板」或「复制到面板」。
 */
export function LibraryDetail({
  item,
  clis,
  same,
  revision,
  onChanged,
  onDeleted,
  onPickCli,
}: {
  item: LibraryItem
  clis: LibraryCli[]
  /** 同名的几份（面板里的、各 Agent 自己目录里的）：头部可以切换看哪一份 */
  same: LibraryItem[]
  /** 外面换了一次数据（保存、复制后）就重读一遍 */
  revision: number
  onChanged: () => void
  onDeleted: () => void
  /** 切到别的 Agent 里那一份：路由由页面统一写 */
  onPickCli: (cli: string) => void
}) {
  const { kind, name } = item
  const openMounts = useOpenMounts()
  const [cli, setCli] = useState(item.cli)
  const [content, setContent] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  const [tree, setTree] = useState<LibraryEntry[]>([])
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [del, setDel] = useState(false)
  const [ai, setAi] = useState(false)
  // 配置安全扫描的发现（借鉴 ECC 的 AgentShield）：随主文件一起读
  const [scan, setScan] = useState<{ list: ConfigFinding[]; scope: string }>({ list: [], scope: '' })

  // 编辑器当前的内容：判断「有没有未保存的改动」要用最新值，不能靠闭包里的旧值
  const editor = useRef({ content: '', saved: '' })
  /**
   * 读一次主文件和文件树。
   * onlyTree：只刷新文件树、不动编辑器（外面刷新时用）；
   * 换技能 / 换 Agent 时传 false，必须把新内容写进编辑器。
   */
  const load = (onlyTree = false) =>
    api
      .libraryFile(cli, kind, name)
      .then((f: LibraryFile) => {
        // 有未保存的改动时只刷新文件树，不覆盖编辑器：刷新是保存 / 复制 / 加文件带出来的，
        // 用户在编辑器里没保存的内容不能因此丢掉
        const dirty = editor.current.content !== editor.current.saved
        if (!onlyTree || !dirty) {
          setContent(f.content)
          setSaved(f.content)
          editor.current = { content: f.content, saved: f.content }
        }
        setTree(entriesOf(f))
        setScan({ list: f.scan ?? [], scope: f.scanScope ?? '' })
        setTruncated(!!f.tree?.truncated)
        setError('')
      })
      .catch((e) => setError((e as Error).message))

  useEffect(() => {
    setContent(null)
    setSaved('')
    setTree([])
    editor.current = { content: '', saved: '' }
    void load()
    // load 每次渲染都是新的函数，只在换项、换 Agent 或外面刷新时重读
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [cli, kind, name])

  // 外面刷新（保存 / 复制 / 改了附加文件）时重读：只刷文件树，编辑器和未保存的改动都不动
  useEffect(() => {
    if (!revision) return
    void load(true)
    // 只跟着 revision 走；load 每次渲染都是新的函数
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])

  // 每次渲染都记下最新的编辑器内容，供上面的「有没有未保存改动」判断。
  // 不能放进 effect：effect 是按声明顺序跑完的，切技能后它会用上一项的旧值把 ref 盖回去，
  // 于是新技能的读取被当成「有未保存改动」而拒绐写入，编辑器一直停在读取中
  editor.current = { content: content ?? '', saved }

  const here = same.filter((i) => i.name === name)
  const path = here.find((i) => i.cli === cli)?.path ?? item.path
  const label = (id: string) => clis.find((c) => c.id === id)?.name ?? id
  const dirty = content !== null && content !== saved
  // 面板里的那份才能改；Agent 自己目录里的只看
  const readonly = cli !== ALL_AGENTS
  // AI 优化要改的是 md 文件：toml 格式的命令不用 AI 改，免得格式被换掉
  const canAi = !readonly && (kind === 'skill' || clis.find((c) => c.id === cli)?.commandFormat === 'md')

  const save = async () => {
    setBusy(true)
    try {
      await api.saveLibraryFile({ cli, kind, name, content: content ?? '' })
      setSaved(content ?? '')
      toast.success(t('已保存'))
      onChanged()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // 附加文件的读写都走这三个接口；后端没落地时报错直接显示给用户
  const filesApi: FilesApi = {
    read: (p) => api.libraryEntry({ cli, kind, name, path: p }) as Promise<LibraryEntryContent>,
    save: async (p, text) => {
      await api.saveLibraryEntry({ cli, kind, name, path: p, content: text })
    },
    remove: async (p) => {
      await api.deleteLibraryEntry({ cli, kind, name, path: p })
    },
    rename: async (from, to_) => {
      await api.renameLibraryEntry({ cli, kind, name, from, to: to_ })
    },
    // 只刷新文件树：附加文件保存、改名、删除后重读，编辑器里主文件没保存的改动不能被冲掉
    // （主文件和附加文件共用一个编辑区后，先写主文件、再去改附加文件是常见操作）
    reload: () => load(true),
  }

  const pick = (id: string) => {
    setCli(id)
    onPickCli(id)
  }

  return (
    // Skill：文件浏览区铺满剩下的高度（自己滚动）；命令只有一个文件，整页滚动
    <main
      className={cn(
        'flex min-w-0 flex-1 flex-col md:h-full',
        kind === 'skill' ? 'md:overflow-hidden' : 'md:overflow-y-auto',
      )}
    >
      <DetailHeader
        compact
        quietSave
        leading={
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text">
            {kind === 'skill' ? <Sparkles className="h-5 w-5" /> : <Terminal className="h-5 w-5" />}
          </span>
        }
        title={(kind === 'command' ? '/' : '') + name}
        meta={<Badge className="text-caption">{kind === 'skill' ? 'Skill' : t('命令')}</Badge>}
        subtitle={here.find((i) => i.cli === cli)?.description || here[0]?.description || t('没有说明')}
        save={{ status: 'idle', error: '' }}
        actions={
          canAi && (
            <Button size="sm" variant="secondary" onClick={() => setAi(true)} disabled={busy || content === null}>
              <Sparkles className="h-4 w-4 text-accent-text" />
              {t('AI 优化')}
            </Button>
          )
        }
        more={
          !readonly && (
            <MenuItem danger onSelect={() => setDel(true)} disabled={busy}>
              <Trash2 className="h-4 w-4" />
              {t('删除')}
            </MenuItem>
          )
        }
      />

      <div
        className={cn(
          'flex w-full flex-col gap-3 px-4 md:px-8',
          kind === 'skill' ? 'py-2.5' : 'max-w-[1100px] gap-4 pt-5 pb-12',
        )}
      >
        <CopyWhere
          here={here}
          cli={cli}
          path={path}
          label={label}
          onPick={pick}
          // 命令、按项目生效的技能不对外（外面分不清是哪个项目）
          onMount={
            kind === 'skill' && activationIn(here, cli) !== 'project' ? () => openMounts(skillItemId(name)) : undefined
          }
        />
        {readonly && (
          <AgentCopyNotice
            cli={cli}
            kind={kind}
            name={name}
            cliName={label(cli)}
            hasPanelCopy={here.some((i) => i.cli === ALL_AGENTS)}
            onAdopted={() => {
              onChanged()
              pick(ALL_AGENTS)
            }}
          />
        )}

        {kind === 'skill' && !readonly && (
          <SkillActivation name={name} value={activationIn(here, cli)} onChanged={onChanged} />
        )}

        <ScanFindings
          findings={scan.list}
          onIgnore={async (f) => {
            await configScanApi.ignore(f, scan.scope)
            setScan((s) => ({ ...s, list: s.list.filter((x) => x !== f) }))
          }}
        />

        {kind === 'command' &&
          (error || content === null ? (
            <Status error={error} />
          ) : (
            <section className="flex flex-col gap-2">
              <div className="flex min-h-8 flex-wrap items-center gap-2">
                <h3 className="text-body font-medium">{t('命令文件')}</h3>
                {dirty && <span className="text-footnote text-warning">{t('未保存')}</span>}
                {dirty && (
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button size="sm" variant="secondary" onClick={() => setContent(saved)}>
                      <Undo2 className="h-3.5 w-3.5" />
                      {t('重置')}
                    </Button>
                    <Button size="sm" onClick={save} disabled={busy}>
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      {t('保存')}
                    </Button>
                  </div>
                )}
              </div>
              <Textarea
                id={MAIN_EDITOR_ID}
                value={content}
                readOnly={readonly}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                className="h-[min(62vh,640px)] resize-none font-mono text-footnote leading-relaxed"
                aria-label={t('内容')}
              />
            </section>
          ))}
      </div>

      {kind === 'skill' &&
        (error || content === null ? (
          <div className="px-4 md:px-8">
            <Status error={error} />
          </div>
        ) : readonly ? (
          // Agent 自己目录里的只读：和自带 Skill 一样的阅读区
          <SkillBrowser
            entries={tree}
            truncated={truncated}
            read={(p) =>
              p
                ? (api.libraryEntry({ cli, kind, name, path: p }) as Promise<LibraryEntryContent>)
                : Promise.resolve({ path: 'SKILL.md', exists: true, content, size: new Blob([content]).size })
            }
            resetKey={`${cli}:${name}`}
          />
        ) : (
          // 主文件和附加文件在同一个编辑区：左边文件树（SKILL.md 置顶、默认选中），右边一个编辑器
          <SkillFiles
            entries={tree}
            truncated={truncated}
            api={filesApi}
            mainPath="SKILL.md"
            mainDirty={dirty}
            mainEditorId={MAIN_EDITOR_ID}
            main={{
              content,
              onChange: setContent,
              dirty,
              busy,
              onSave: () => void save(),
              onReset: () => setContent(saved),
            }}
          />
        ))}

      {canAi && (
        <AssistDialog
          open={ai}
          onOpenChange={setAi}
          kind={kind}
          title={kind === 'command' ? `/${name}` : name}
          subject={{ cli, name, content: content ?? '' }}
          onApply={async (p) => {
            if (p.kind !== 'skill' && p.kind !== 'command') return
            await api.saveLibraryFile({ cli, kind, name, content: p.content })
            // AI 已经把新内容写进文件：这里必须把它读进编辑器（load() 而不是 load(true)），
            // 否则编辑器里还停着应用前的旧内容，看起来像没生效
            editor.current = { content: '', saved: '' }
            await load()
            toast.success(t('已更新「{name}」', { name }))
            onChanged()
          }}
        />
      )}

      <ConfirmDialog
        open={del}
        onOpenChange={(o) => !o && setDel(false)}
        title={t('删除「{name}」？', { name })}
        description={
          here.length > 1
            ? t('只删面板里的这一份，Agent 自己目录里的同名项不动。文件会从磁盘上删掉，不能撤销。')
            : t('删掉后面板里的 Agent 都用不了它，文件会从磁盘上删掉，不能撤销。')
        }
        onConfirm={async () => {
          try {
            await api.deleteLibraryFile(cli, kind, name)
            setDel(false)
            // Agent 自己的目录里还有同名的：换过去继续看这一项，否则回空态
            const next = here.find((i) => i.cli !== cli)
            onChanged()
            if (next) {
              setCli(next.cli)
              onPickCli(next.cli)
            } else onDeleted()
          } catch (e) {
            toast.error((e as Error).message)
          }
        }}
      />
    </main>
  )
}

/** 读取中 / 读取失败 */
function Status({ error }: { error: string }) {
  return error ? (
    <p className="text-body text-warning">{t('读取失败：{error}', { error })}</p>
  ) : (
    <p className="text-body text-subtle">{t('读取中…')}</p>
  )
}
