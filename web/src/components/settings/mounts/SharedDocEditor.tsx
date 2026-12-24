import { useEffect, useState } from 'react'
import { Eye, Loader2, PenLine, RotateCcw, Save } from 'lucide-react'
import type { SharedDocState } from '@shared/shared-doc/schema'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Markdown } from '@/components/tasks/Markdown'
import { Group } from '../parts'

const NO_TEAM = new Set<string>()
type Mode = 'edit' | 'preview'

// 模块状态：没保存的草稿。旁边就有「去改全局说明」，跳走、换到别的设置页这一块就没了，写了半天的字不能跟着丢
let kept: string | undefined

/**
 * 「约定」：挂载时带过去的通用约定正文。面板里的对话不读这份，它们带的是角色自己的通用约束和「全局说明」。
 */
export function SharedDocEditor({
  unused,
  onGlobalDoc,
}: {
  /** 哪个 Agent 都没勾「通用约定」：改了也没人读，要说一声 */
  unused: boolean
  /** 去「说明与技能」改全局说明 */
  onGlobalDoc: () => void
}) {
  const [st, setSt] = useState<SharedDocState | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode>('edit')
  const [busy, setBusy] = useState(false)

  const edit = (text: string) => {
    kept = text
    setDraft(text)
  }
  const apply = (s: SharedDocState) => {
    kept = undefined
    setSt(s)
    setDraft(s.body)
  }
  useEffect(() => {
    api
      .sharedDoc()
      .then((s) => {
        setSt(s)
        setDraft(kept ?? s.body)
      })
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

  return (
    <Group title={t('约定')} plain>
      <p className="pb-2.5 pl-1 text-footnote leading-relaxed text-subtle">
        {t(
          '勾了「通用约定」的 Agent 每次启动都会读到这一段。你在「说明与技能」里写给它的全局说明，也会接在后面一起带过去。',
        )}{' '}
        <Button variant="link" onClick={onGlobalDoc}>
          {t('去改全局说明')}
        </Button>
      </p>
      {unused && (
        <p className="pb-2.5 pl-1 text-footnote leading-relaxed text-warning">
          {t('上面哪个 Agent 都没勾「通用约定」，这一段现在不会带过去。')}
        </p>
      )}
      <div data-surface="" className="flex min-h-[340px] flex-col overflow-hidden rounded-xl bg-sel/40">
        <div className="flex flex-wrap items-center gap-2 border-b bg-panel/60 px-3 py-2">
          <span className="text-footnote font-medium">{t('通用约定')}</span>
          {dirty && <span className="text-xs text-subtle">{t('已修改，保存后生效')}</span>}
          <div className="ml-auto flex flex-wrap items-center gap-1">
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
        {mode === 'edit' ? (
          <Textarea
            value={draft}
            onChange={(e) => edit(e.target.value)}
            spellCheck={false}
            aria-label={t('通用约定')}
            placeholder={t('写给所有 Agent 看、离开面板也成立的约定：语言、提问方式、安全边界…')}
            className="min-h-[300px] flex-1 resize-y rounded-none border-0 bg-transparent px-4 py-3 font-mono text-body leading-[1.65] focus:ring-0"
          />
        ) : (
          <div className="max-h-[520px] min-h-[300px] overflow-y-auto px-5 py-4">
            {draft.trim() ? (
              <Markdown text={draft} teamNames={NO_TEAM} />
            ) : (
              <p className="text-body text-subtle">{t('还没有内容')}</p>
            )}
          </div>
        )}
      </div>
    </Group>
  )
}
