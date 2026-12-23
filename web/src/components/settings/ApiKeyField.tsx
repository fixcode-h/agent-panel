import { useState } from 'react'
import { t } from '@shared/i18n'
import { isMasked, maskedTail, replacesSecret } from '@shared/setting-fields/secrets'
import { SecretField } from '@/components/ui/secret-field'

/** API 配置的密钥：存好的只显示末四位（原文不回到网页），输入新的就是替换，点「清除」才是删掉 */
export function ApiKeyField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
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
    </div>
  )
}
