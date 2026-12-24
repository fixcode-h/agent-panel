import { useState } from 'react'
import { ChevronLeft, Loader2, X } from 'lucide-react'
import { API_PROTOCOLS, API_PROTOCOL_LABEL, type ApiConfig, type ApiProtocol } from '@shared/accounts'
import { apiBaseUrl, findVendor } from '@shared/cli/api-vendors'
import { t } from '@shared/i18n'
import { apiCliName } from '@shared/providers/view'
import { useModelCatalog } from '@/lib/model-catalog'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ChipGroup } from '@/components/ui/chip-group'
import { IconButton } from '@/components/ui/icon-button'
import { Input, Select } from '@/components/ui/input'
import { ApiKeyField } from '../ApiKeyField'
import { DetectedApis } from '../DetectedApis'
import { ConfirmTiers } from './ConfirmTiers'
import type { ModelForm } from './model-form'
import { endpointPatch, freeName, needsKey, newApi, startModels, vendorNames } from './provider-ops'
import { ProbeResult } from './ProviderModels'
import { readModels, setCardOpen } from './provider-state'

const CUSTOM = '__custom'

/**
 * 加一家供应商（设计稿 4 期的主路径）：选厂家 → 填密钥 → 连一下、把模型读出来 → 确认三档 → 直接能用。
 * 连上了马上存进列表（密钥不会因为关掉窗口丢了），确认三档是另一步；连不上也能先存下来，以后再试
 */
export function AddProvider({
  form,
  from,
  closable,
  onStored,
  onDone,
}: {
  form: ModelForm
  /** found：直接看本机识别到的 */
  from: 'new' | 'found'
  closable: boolean
  /** 存进列表了：还要留在这里确认三档，外面别因为「已经有供应商了」把它收掉 */
  onStored: () => void
  onDone: () => void
}) {
  const entries = useModelCatalog()?.entries
  const [draft, setDraft] = useState<ApiConfig>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 存好以后按 id 从列表里取：确认三档时模型列表可能又变了 */
  const [saved, setSaved] = useState<{ id: string; found: number }>()
  const added = saved && form.apis.find((a) => a.id === saved.id)
  const vendor = draft && findVendor(draft.name)

  const pick = (name: string) => {
    setError('')
    setDraft((d) => ({
      ...newApi(name === CUSTOM ? t('自定义 API') : name),
      // 换了厂家，已经填好的密钥留着：多半是先粘了密钥才发现选错了
      apiKey: d?.apiKey ?? '',
    }))
  }
  const change = (p: Partial<ApiConfig>) => {
    setError('')
    setDraft((d) => d && { ...d, ...p })
  }
  const store = (a: ApiConfig, found: number) => {
    // 一个模型都还没有时没有三档可确认：直接展开这一家的卡片，在那里读模型或手动填
    if (!a.models.length) setCardOpen(a.id, true)
    form.setApis((l) => [...l, { ...a, name: freeName(a.name.trim() || t('自定义 API'), l) }])
    if (!a.models.length) return onDone()
    setSaved({ id: a.id, found })
    onStored()
  }
  const connect = async () => {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      const list = await readModels(draft)
      if (!list.length) throw new Error(t('连上了，但没有读到模型。先存下来，再到「编辑」里手动填模型名'))
      store({ ...draft, models: startModels(draft, list, entries) }, list.length)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const ready = !!draft && !!apiBaseUrl(draft) && (!!draft.apiKey.trim() || !needsKey(draft))

  if (added)
    return (
      <Panel plain={!closable}>
        <ConfirmTiers a={added} found={saved.found} form={form} onDone={onDone} />
      </Panel>
    )
  return (
    <Panel plain={!closable}>
      <div className="flex items-center gap-2">
        {draft && (
          <IconButton
            icon={ChevronLeft}
            label={t('返回')}
            onClick={() => {
              setDraft(undefined)
              setError('')
            }}
          />
        )}
        <span className="min-w-0 flex-1 text-body font-medium">
          {draft ? t('连接 {name}', { name: draft.name || t('自定义 API') }) : t('选一家供应商')}
        </span>
        {closable && <IconButton icon={X} label={t('先不加')} onClick={onDone} />}
      </div>
      {!draft && (
        <>
          <ChipGroup
            label={t('供应商')}
            value=""
            onChange={pick}
            options={[...vendorNames().map((id) => ({ id, label: id })), { id: CUSTOM, label: t('自定义接口…') }]}
          />
          {(from === 'found' || !form.apis.length) && (
            <DetectedApis apis={form.apis} onAdd={(a) => store(a, a.models.length)} />
          )}
        </>
      )}
      {draft && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          {!vendor && <CustomFields a={draft} onChange={change} />}
          <div className="flex flex-col gap-1.5">
            <span className="text-footnote text-subtle">{t('密钥')}</span>
            <ApiKeyField value={draft.apiKey} onChange={(apiKey) => change({ apiKey })} />
            {!needsKey(draft) && <span className="text-caption text-subtle">{t('接口在本机，一般不用填密钥')}</span>}
          </div>
          {error && <ProbeResult a={draft} probe={{ ok: false, message: error }} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={!ready || busy}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? t('正在连接…') : t('连接并读出模型')}
            </Button>
            {error && (
              <Button size="sm" variant="ghost" onClick={() => store(draft, 0)}>
                {t('先存下来，以后再试')}
              </Button>
            )}
            <span className="min-w-0 flex-1 text-caption text-subtle">
              {t('它的模型会交给 {cli} 跑，以后能改', { cli: apiCliName(draft) || t('能用这种协议的 Agent') })}
            </span>
          </div>
        </form>
      )}
    </Panel>
  )
}

/** plain：一家都没有时它就是这一组的全部内容，不再套一层底 */
const Panel = ({ plain, children }: { plain: boolean; children: React.ReactNode }) => (
  <div
    data-surface={plain ? undefined : ''}
    data-add-provider=""
    className={cn('flex flex-col gap-4', !plain && 'rounded-lg bg-field/60 p-4')}
  >
    {children}
  </div>
)

/** 不在厂家表里的：名称、协议、接口地址自己填 */
function CustomFields({ a, onChange }: { a: ApiConfig; onChange: (p: Partial<ApiConfig>) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="flex flex-col gap-1.5 text-footnote text-subtle">
        {t('名称')}
        <Input
          size="sm"
          value={a.name}
          maxLength={60}
          onChange={(e) => onChange({ name: e.target.value })}
          aria-label={t('供应商名称')}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-footnote text-subtle">
        {t('接口协议')}
        <Select
          size="sm"
          aria-label={t('接口协议')}
          value={a.protocol}
          onChange={(e) => {
            const protocol = e.target.value as ApiProtocol
            onChange({ protocol, endpoints: { [protocol]: a.baseUrl } })
          }}
          options={API_PROTOCOLS.map((p) => ({ value: p, label: API_PROTOCOL_LABEL[p] }))}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-footnote text-subtle sm:col-span-2">
        {t('接口地址')}
        <Input
          size="sm"
          value={a.baseUrl}
          onChange={(e) => onChange(endpointPatch(a, a.protocol, e.target.value))}
          placeholder="https://api.example.com/v1"
          spellCheck={false}
          aria-label={t('接口地址')}
          className="font-mono"
        />
      </label>
    </div>
  )
}
