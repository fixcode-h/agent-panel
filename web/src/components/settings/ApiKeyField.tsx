import { t } from '@shared/i18n'
import { isMasked, maskedTail } from '@shared/setting-fields/secrets'
import { SecretField } from '@/components/ui/secret-field'

/** API 配置的密钥：存好的只显示末四位（原文不回到网页），输入新的就是替换，点「清除」才是删掉 */
export function ApiKeyField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const stored = isMasked(value)
  return (
    <SecretField
      s={{ key: 'apiKey', label: t('密钥'), placeholder: 'sk-…' }}
      reveal
      state={{
        hints: stored ? { apiKey: { tail: maskedTail(value) } } : {},
        patch: value && !stored ? { apiKey: value } : {},
        edit: (_k, v) => onChange(v),
        clear: () => onChange(''),
      }}
    />
  )
}
