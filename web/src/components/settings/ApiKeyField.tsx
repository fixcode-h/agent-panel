import { useState } from 'react'
import { t } from '@shared/i18n'
import { isMasked, maskedTail, replacesSecret } from '@shared/setting-fields/secrets'
import { SecretField } from '@/components/ui/secret-field'

/**
 * API 配置的密钥：存好的只显示末四位（原文不回到网页），输入新的就是替换，点「清除」才是删掉。
 * lost：存着但解不开了（useLostKeys 里有这一家），标红让用户重新填
 */
export function ApiKeyField({
  value,
  onChange,
  lost = false,
}: {
  value: string
  onChange: (v: string) => void
  lost?: boolean
}) {
  // 存着密钥时刚敲的几个字先留在这里，算「换成新的」了才交出去（见 replacesSecret）
  const [typed, setTyped] = useState('')
  const stored = isMasked(value)
  const shown = stored ? typed : value
  const put = (v: string, left = false) => {
    const hold = stored && !replacesSecret(v, left)
    setTyped(hold ? v : '')
    if (!hold) onChange(v)
  }
  return (
    <div onBlur={() => typed && put(typed, true)}>
      <SecretField
        s={{ key: 'apiKey', label: t('密钥'), placeholder: 'sk-…' }}
        reveal
        state={{
          hints: stored ? { apiKey: { tail: maskedTail(value) } } : {},
          patch: shown ? { apiKey: shown } : {},
          edit: (_k, v) => put(v),
          clear: () => {
            setTyped('')
            onChange('')
          },
        }}
      />
      {lost && !shown && <p className="pt-1 text-footnote text-danger">{t('这家的密钥解不开了，请重新填')}</p>}
    </div>
  )
}
