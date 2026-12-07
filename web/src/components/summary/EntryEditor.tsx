/**
 * 提炼页就地改一条（ADR 0101）：标题、思路、做法（问题是现象 / 原因 / 修复）、验证，一行一点；
 * 关键代码每段一个勾选框，决定写不写进报告（去掉的就从这一条里拿掉）。
 * 改的是待确认的草稿，保存后进页面状态（刷新还在），确认生成时写进报告；再次生成会带回这些改动
 */
import { useState } from 'react'
import { Check } from 'lucide-react'
import type { SummaryEntry } from '@shared/summary'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'

type Field = 'approach' | 'content' | 'symptom' | 'cause' | 'fix' | 'verify'

const FIELDS: Record<SummaryEntry['kind'], { key: Field; label: () => string }[]> = {
  need: [
    { key: 'approach', label: () => t('思路') },
    { key: 'content', label: () => t('做法') },
    { key: 'verify', label: () => t('验证') },
  ],
  bug: [
    { key: 'symptom', label: () => t('现象') },
    { key: 'cause', label: () => t('原因') },
    { key: 'fix', label: () => t('修复') },
    { key: 'verify', label: () => t('验证') },
  ],
}

export function EntryEditor({
  entry,
  onSave,
  onCancel,
}: {
  entry: SummaryEntry
  onSave: (patch: Partial<SummaryEntry>) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(() => ({
    title: entry.title,
    approach: entry.approach,
    content: entry.content,
    symptom: entry.symptom,
    cause: entry.cause,
    fix: entry.fix,
    verify: entry.verify,
  }))
  const [keep, setKeep] = useState(() => entry.code.map(() => true))
  const save = () =>
    onSave({
      ...Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim()])),
      code: entry.code.filter((_, i) => keep[i]),
    })
  return (
    <div
      className="mt-2 flex min-w-0 flex-col gap-2.5"
      data-summary-editor
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel()
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save()
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-xs text-subtle">{t('标题')}</span>
        <Input
          autoFocus
          value={draft.title}
          maxLength={120}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          className="h-8 text-body"
        />
      </label>
      {FIELDS[entry.kind].map((f) => (
        <label key={f.key} className="flex flex-col gap-1">
          <span className="text-xs text-subtle">
            {f.label()}
            {f.key !== 'approach' && <span className="ml-1.5">{t('一行一点')}</span>}
          </span>
          <Textarea
            value={draft[f.key]}
            rows={Math.min(6, Math.max(2, draft[f.key].split('\n').length))}
            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
            className="text-body leading-relaxed"
          />
        </label>
      ))}
      {entry.code.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-subtle">{t('关键代码')}</span>
          {entry.code.map((c, i) => (
            <Checkbox
              key={i}
              checked={keep[i]}
              onChange={(v) => setKeep(keep.map((x, j) => (j === i ? v : x)))}
              label={<span className="font-mono text-xs">{c.file || t('第 {n} 段', { n: i + 1 })}</span>}
              hint={t('{n} 行 · 取消勾选就不写进报告', { n: c.text.split('\n').length })}
            />
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <span className="text-xs text-subtle">{t('Ctrl+Enter 保存，Esc 放弃')}</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onCancel}>
          {t('取消')}
        </Button>
        <Button size="sm" disabled={!draft.title.trim()} onClick={save}>
          <Check className="h-3.5 w-3.5" />
          {t('保存')}
        </Button>
      </div>
    </div>
  )
}
