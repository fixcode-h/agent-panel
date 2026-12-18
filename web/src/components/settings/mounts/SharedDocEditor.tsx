import { useEffect, useState } from 'react'
import { Eye, FileText, Loader2, PenLine, RotateCcw, Save } from 'lucide-react'
import type { SharedDocSkill, SharedDocState } from '@shared/shared-doc/schema'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Markdown } from '@/components/tasks/Markdown'
import { CopyText, Group } from '../parts'

const NO_TEAM = new Set<string>()
type Mode = 'edit' | 'preview' | 'file'

const SOURCE: Record<SharedDocSkill['source'], () => string> = {
  builtin: () => t('自带'),
  plugin: () => t('插件'),
  mine: () => t('我的'),
}
const BLOCKED: Record<NonNullable<SharedDocSkill['blocked']>, () => string> = {
  'needs-tools': () => t('要用插件的工具，离开面板用不了'),
  enhanced: () => t('正文里用到面板的工具，还没拆出通用版'),
}

/**
 * 面板目录里给面板外 Agent 读的 AGENTS.md：通用约定（能改）+ 技能索引（勾哪些列进去）。
 * 面板里的对话不读这份，它们的全局说明在「说明与技能」里改。
 */
export function SharedDocEditor() {
  const [st, setSt] = useState<SharedDocState | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode>('edit')
  const [busy, setBusy] = useState(false)

  const apply = (s: SharedDocState) => {
    setSt(s)
    setDraft(s.body)
  }
  useEffect(() => {
    api
      .sharedDoc()
      .then(apply)
      .catch((e) => setError((e as Error).message))
  }, [])

  if (error) return <p className="pt-4 text-body text-warning">{t('读取失败：{error}', { error })}</p>
  if (!st) return null

  const dirty = draft !== st.body
  const save = async (body: string | null) => {
    if (busy) return
    setBusy(true)
    try {
      apply(await api.saveSharedDoc({ body }))
      toast.success(body === null ? t('已恢复默认') : t('已保存'))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // 勾选马上生效：只带技能名单，不动正在编辑的正文草稿
  const toggle = async (name: string, on: boolean) => {
    const off = st.skills.filter((s) => !s.blocked && (s.name === name ? !on : !s.listed)).map((s) => s.name)
    try {
      const next = await api.saveSharedDoc({ skillsOff: off })
      setSt(next)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const listed = st.skills.filter((s) => s.listed).length

  return (
    <>
      <Group title={t('面板目录的 AGENTS.md')} plain>
        <p className="pb-2 pl-1 text-footnote leading-relaxed text-subtle">
          {t(
            '挂载了的 Agent 读的就是这份文件：上半是通用约定，下半是技能索引。面板自己生成，技能或这里的设置变了会重新生成。面板里的对话不读它，它们的全局说明在「说明与技能」里改。',
          )}
        </p>
        <div className="flex items-center gap-2 pb-2 pl-1">
          <span className="shrink-0 text-footnote text-subtle">{t('位置')}</span>
          <CopyText text={st.path} title={t('复制路径')} />
        </div>
        <div data-surface="" className="flex min-h-[340px] flex-col overflow-hidden rounded-xl bg-sel/40">
          <div className="flex flex-wrap items-center gap-2 border-b bg-panel/60 px-3 py-2">
            <span className="text-footnote font-medium">{t('通用约定')}</span>
            {dirty && <span className="text-xs text-subtle">{t('已修改，保存后生效')}</span>}
            <div className="ml-auto flex items-center gap-1">
              <Segmented
                size="sm"
                label={t('编辑、预览或看整份文件')}
                value={mode}
                onChange={setMode}
                options={[
                  { id: 'edit', label: t('编辑'), icon: PenLine },
                  { id: 'preview', label: t('预览'), icon: Eye },
                  { id: 'file', label: t('整份文件'), icon: FileText },
                ]}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || (!st.custom && !dirty)}
                onClick={() => void save(null)}
                title={t('换回内置通用约束里离开面板也成立的那部分，以后跟着内置的更新')}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('恢复默认')}
              </Button>
              <Button size="sm" disabled={!dirty || busy} onClick={() => void save(draft)}>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                {t('保存')}
              </Button>
            </div>
          </div>
          {mode === 'edit' && (
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              aria-label={t('通用约定')}
              placeholder={t('写给所有 Agent 看、离开面板也成立的约定：语言、提问方式、安全边界…')}
              className="min-h-[300px] flex-1 resize-y rounded-none border-0 bg-transparent px-4 py-3 font-mono text-body leading-[1.65] focus:ring-0"
            />
          )}
          {mode === 'preview' && (
            <div className="max-h-[520px] min-h-[300px] overflow-y-auto px-5 py-4">
              {draft.trim() ? (
                <Markdown text={draft} teamNames={NO_TEAM} />
              ) : (
                <p className="text-body text-subtle">{t('还没有内容')}</p>
              )}
            </div>
          )}
          {mode === 'file' && (
            <pre
              data-shared-doc-file
              className="max-h-[520px] min-h-[300px] overflow-auto px-4 py-3 font-mono text-footnote leading-relaxed whitespace-pre-wrap"
            >
              {st.content}
            </pre>
          )}
        </div>
      </Group>

      <Group
        title={t('技能索引')}
        plain
        aside={
          <span className="font-normal">{t('{n} / {total} 个列进去', { n: listed, total: st.skills.length })}</span>
        }
      >
        <p className="pb-2 pl-1 text-footnote leading-relaxed text-subtle">
          {t(
            '索引里只写技能名、什么时候用和 SKILL.md 的位置，技能本身不复制。Agent 觉得用得上时自己去读。设成「按项目」的技能不列。',
          )}
        </p>
        <Card as="ul" className="flex flex-col divide-y overflow-hidden">
          {st.skills.map((s) => (
            <li key={s.name} data-shared-skill={s.name} className="flex items-start gap-3 px-4 py-2.5">
              <Checkbox
                className="mt-0.5"
                checked={s.listed}
                disabled={!!s.blocked}
                ariaLabel={t('列进索引：{name}', { name: s.name })}
                title={s.blocked ? BLOCKED[s.blocked]() : undefined}
                onChange={(v) => void toggle(s.name, v)}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-body">{s.name}</span>
                  <span className="text-xs text-subtle">{SOURCE[s.source]()}</span>
                </span>
                <span className="text-footnote leading-relaxed text-subtle">
                  {s.blocked ? BLOCKED[s.blocked]() : s.when}
                </span>
              </span>
            </li>
          ))}
        </Card>
      </Group>
    </>
  )
}
