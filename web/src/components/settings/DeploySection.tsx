import { useEffect, useState } from 'react'
import { toast } from '@/lib/toast'
import { Eye, Loader2, PenLine, RotateCcw, Rocket, Save, Sparkles } from 'lucide-react'
import type { DeployConfig, DeployState, DeployStatus } from '@shared/deploy'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { cliColor } from '@/lib/cli-style'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { Segmented } from '@/components/ui/segmented'
import { Markdown } from '@/components/tasks/Markdown'
import { Optimizer } from '@/components/projects/ProjectDocs'
import { Group, Row } from './parts'

const NO_TEAM = new Set<string>()

const DOC_STATUS: Record<DeployStatus, string> = {
  missing: t('未部署'),
  same: t('已是最新'),
  changed: t('内容不同，部署时旧文件备份为 .bak'),
}

/**
 * 部署：全局说明（AGENTS.md）随系统提示词带上，开关打开时也写进各个 CLI 的用户目录。
 * 以前这里还能勾技能放进 ~/.agents/skills/<分类>/<名字>/，会污染 Agent 自己的目录：
 * 2026-12-06 起去掉（ADR 0100），勾过的技能迁移成「每个对话都带」（迁移 0017），单个技能要装到 Agent 去技能详情里装。
 */
export function DeploySection() {
  const { clis } = useData()
  // 只有已安装、已启用的 CLI 能部署；没启用的列出来但不能选
  const active = (id: string) => clis.some((c) => c.id === id && c.installed && c.enabled)
  const [st, setSt] = useState<DeployState | null>(null)
  const [draft, setDraft] = useState<DeployConfig | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [optimizing, setOptimizing] = useState(false)
  const [busy, setBusy] = useState<'' | 'save' | 'run'>('')

  const apply = (s: DeployState) => {
    setSt(s)
    setDraft(s.config)
  }
  useEffect(() => {
    api
      .deployState()
      .then(apply)
      .catch((e) => setError((e as Error).message))
  }, [])

  if (error) return <p className="text-body text-warning">{t('读取失败：{error}', { error })}</p>
  if (!st || !draft) return <p className="text-body text-subtle">{t('读取中…')}</p>

  const dirty = JSON.stringify(draft) !== JSON.stringify(st.config)
  const set = (patch: Partial<DeployConfig>) => setDraft({ ...draft, ...patch })
  const toggle = (id: string, on: boolean) =>
    set({ clis: on ? [...draft.clis, id] : draft.clis.filter((x) => x !== id) })

  const save = async () => {
    setBusy('save')
    try {
      apply(await api.saveDeploy(draft))
      toast.success(t('已保存'))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const run = async () => {
    setBusy('run')
    try {
      const { result: r, state } = await api.runDeploy({
        ...draft,
        clis: draft.clis.filter(active),
        overwrite: true,
      })
      apply(state)
      const docs = r.docs.filter((d) => d.result === 'created' || d.result === 'updated').length
      const cleared = r.docs.filter((d) => d.result === 'removed').length
      toast.success(
        docs
          ? t('部署好了：全局说明写入 {n} 个 Agent', { n: docs })
          : draft.writeFiles
            ? t('都已经是最新的了')
            : t('已保存'),
      )
      if (cleared) toast.info(t('已清掉 {n} 个 Agent 目录里以前部署的全局说明', { n: cleared }))
      const keptDocs = r.docs.filter((d) => d.result === 'kept')
      if (keptDocs.length)
        toast.warning(
          t('{files} 是以前部署后又改过的，没有删，需要的话自己处理', {
            files: keptDocs.map((d) => d.path).join(t('、')),
          }),
          { duration: 8000 },
        )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="flex flex-col">
      <p className="text-body leading-relaxed text-subtle">
        {t(
          '全局说明在面板每次启动下面选中的 Agent 时随系统提示词带上，所有项目都适用，不写进 Agent 自己的目录。技能不在这里部署：面板的技能自动装在 ~/.agent-panel 里交给 Agent，要在面板外用就到「Skills → 自带 Skill」里把单个技能安装到 Agent。',
        )}
      </p>

      <Group title={t('全局说明（AGENTS.md）')}>
        <div data-surface="" className="flex min-h-[380px] flex-col overflow-hidden rounded-xl bg-sel/40">
          <div className="flex flex-wrap items-center gap-2 border-b bg-panel/60 px-3 py-2">
            <span className="font-mono text-footnote">AGENTS.md</span>
            {draft.agentsMd !== st.config.agentsMd && (
              <span className="text-xs text-subtle">{t('已修改，保存或部署时写入')}</span>
            )}
            <div className="ml-auto flex items-center gap-1">
              <Segmented
                size="sm"
                label={t('编辑或预览')}
                value={mode}
                onChange={setMode}
                options={[
                  { id: 'edit', label: t('编辑'), icon: PenLine },
                  { id: 'preview', label: t('预览'), icon: Eye },
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={draft.agentsMd === st.template}
                onClick={() => set({ agentsMd: st.template })}
                title={t('换回内置的通用约束')}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('恢复默认')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setOptimizing(true)}>
                <Sparkles className="h-3.5 w-3.5 text-accent-text" />
                {draft.agentsMd.trim() ? t('AI 优化') : t('AI 生成')}
              </Button>
            </div>
          </div>
          {optimizing && (
            <Optimizer
              title={draft.agentsMd.trim() ? t('用 AI 优化全局说明') : t('用 AI 生成全局说明')}
              hint={t(
                'Agent 在用户目录里只读运行，只写跨项目都成立的约束，不会改任何文件。结果先给你看，采用后再保存。',
              )}
              placeholder={t('想怎么写（可以不填），例如：加上 Windows 下的编码注意事项')}
              busyText={t('正在整理…')}
              start={(request, cli) =>
                api.optimizeGlobalDoc({ content: draft.agentsMd, request, cli, model: '', effort: '' })
              }
              onClose={() => setOptimizing(false)}
              onApply={(c) => {
                set({ agentsMd: c })
                setOptimizing(false)
                toast.success(t('已替换为 AI 给出的内容，保存或部署后生效'))
              }}
            />
          )}
          {mode === 'edit' ? (
            <Textarea
              value={draft.agentsMd}
              onChange={(e) => set({ agentsMd: e.target.value })}
              spellCheck={false}
              aria-label={t('全局说明')}
              placeholder={t('# 全局约束\n\n写给编码助手看、所有项目都适用的约定：语言、编码、提问方式、安全边界…')}
              className="min-h-[320px] flex-1 resize-y rounded-none border-0 bg-transparent px-4 py-3 font-mono text-body leading-[1.65] focus:ring-0"
            />
          ) : (
            <div className="max-h-[520px] min-h-[320px] overflow-y-auto px-5 py-4">
              {draft.agentsMd.trim() ? (
                <Markdown text={draft.agentsMd} teamNames={NO_TEAM} />
              ) : (
                <p className="text-body text-subtle">{t('还没有内容')}</p>
              )}
            </div>
          )}
        </div>
      </Group>

      <TargetsGroup targets={st.targets} draft={draft} active={active} set={set} onToggle={(id, v) => toggle(id, v)} />

      {/* 吸底的操作栏。设置页滚动区域（SettingsPage 里 setSectionScroll 那个 div）底下有 pb-12、两侧 px-5 / md:px-9，
          吸附位置会让开这段内边距，所以这里用 -bottom-12 把栏推到可视区最底下、-mb-12 抵掉滚到底时多出的空白、
          pb-15（= 12 + 3）把伸出可视区的那段用同色底填满，-mx 和两侧内边距对齐。改滚动区域的内边距时这里要一起改，
          对不上就会在栏下面或两侧漏出列表（界面检查 stickyLeakProblems 会报）。 */}
      <div className="sticky -bottom-12 z-10 -mx-5 mt-5 -mb-12 flex flex-wrap items-center gap-3 border-t bg-card px-5 pt-3 pb-15 md:-mx-9 md:px-9">
        <span className="ml-auto" />
        <Button variant="secondary" disabled={!dirty || !!busy} onClick={() => void save()}>
          {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {t('保存')}
        </Button>
        <Button disabled={!!busy} onClick={() => void run()}>
          {busy === 'run' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
          {t('部署')}
        </Button>
      </div>
    </div>
  )
}

/** 「交给哪些 Agent」：全局说明默认在启动时带上；打开开关才写进各 Agent 的全局文件，列表显示那些文件的状态 */
function TargetsGroup({
  targets,
  draft,
  active,
  set,
  onToggle,
}: {
  targets: DeployState['targets']
  draft: DeployConfig
  active: (id: string) => boolean
  set: (patch: Partial<DeployConfig>) => void
  onToggle: (id: string, on: boolean) => void
}) {
  return (
    <Group title={t('交给哪些 Agent')}>
      <Row
        title={t('也写进 Agent 的全局文件')}
        desc={t('在终端里直接运行 Agent 也读得到')}
        hint={t(
          '关着时只在面板启动 Agent 时带上，Agent 自己的全局文件不碰；以前部署进去、没改过的那份会清掉，当初备份的 .bak 换回去。打开后点「部署」写进下面的文件。',
        )}
      >
        <Switch
          checked={draft.writeFiles}
          onCheckedChange={(v) => set({ writeFiles: v })}
          aria-label={t('也写进 Agent 的全局文件')}
        />
      </Row>
      <Card as="ul" className="flex flex-col divide-y overflow-hidden">
        {targets.map((d) => (
          <li
            key={d.cli}
            title={active(d.cli) ? undefined : t('没有启用，先在这个 Agent 的设置里启用')}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5"
          >
            <Checkbox
              checked={active(d.cli) && draft.clis.includes(d.cli)}
              disabled={!active(d.cli)}
              onChange={(v) => onToggle(d.cli, v)}
              label={
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: cliColor(d.cli) }} />
                  {d.name}
                </span>
              }
            />
            <span className="min-w-0 flex-1 truncate font-mono text-footnote text-subtle" title={d.path}>
              {d.path}
            </span>
            <span
              className={cn(
                'text-footnote',
                !draft.writeFiles || d.status === 'same'
                  ? 'text-success'
                  : d.status === 'changed'
                    ? 'text-warning'
                    : 'text-subtle',
              )}
            >
              {!active(d.cli) ? t('未启用') : draft.writeFiles ? DOC_STATUS[d.status] : t('启动时带上')}
            </span>
          </li>
        ))}
      </Card>
    </Group>
  )
}
