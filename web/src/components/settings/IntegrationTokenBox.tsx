import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { IntegrationView } from '@shared/integrations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/**
 * 「用 Token 授权」的输入框：大多数工具一个 Token；要填几项的（阿里云 AccessKey ID + Secret）按定义的 tokenFields
 * 给几个框，按换行拼成一串交给服务端（server/integrations.ts 按行拆开逐项作答）。面板不保存
 */
export function IntegrationTokenBox({
  v,
  busy,
  onSubmit,
  onCancel,
}: {
  v: IntegrationView
  busy: boolean
  onSubmit: (token: string) => void
  onCancel: () => void
}) {
  const fields = v.tokenFields.length ? v.tokenFields : [{ label: t('Token'), placeholder: 'ghp_…', secret: true }]
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''))
  const ready = values.every((x) => x.trim())
  const submit = () => ready && !busy && onSubmit(values.map((x) => x.trim()).join('\n'))
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-sel/40 p-3" data-token-box={v.id}>
      <p className="text-footnote leading-relaxed text-muted">
        {v.tokenFields.length
          ? t('只传给本机的 {command}，由它自己保存，面板不保存。', { command: v.command })
          : t('粘贴 Token，只传给本机的 {command}，面板不保存。', { command: v.command })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {fields.map((f, i) => (
          <Input
            key={f.label}
            type={f.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            autoFocus={i === 0}
            value={values[i]}
            onChange={(e) => setValues((p) => p.map((x, j) => (j === i ? e.target.value : x)))}
            placeholder={f.placeholder ?? f.label}
            aria-label={f.label}
            className="min-w-[180px] flex-1 font-mono text-body"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
            }}
          />
        ))}
        <Button size="sm" onClick={submit} disabled={!ready || busy}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t('授权')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('取消')}
        </Button>
      </div>
    </div>
  )
}
