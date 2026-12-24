import { useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import type { ApiConfig } from '@shared/accounts'
import { t } from '@shared/i18n'
import { apiCliName } from '@shared/providers/view'
import { useData } from '@/lib/data'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { ConfirmDialog } from '@/components/ui/dialog'
import { useDetectedApis } from '../DetectedApis'
import { Group } from '../parts'
import { useLostKeys } from '../use-lost-keys'
import { AddProvider } from './AddProvider'
import { BalanceTag, useBalance } from './ProviderBalance'
import { ProviderEdit } from './ProviderEdit'
import { providerUses } from './provider-ops'
import { cardOpen, providerState, setCardOpen, useLastTest } from './provider-state'
import type { ModelForm } from './model-form'

/**
 * 设置 →「模型」第 1 步：接了哪几家供应商。一家一行，写清能不能用、几个模型、由谁跑、还剩多少钱；
 * 点「编辑」在原地展开全部设置。加供应商见 AddProvider
 */
export function ProviderGroup({ form }: { form: ModelForm }) {
  const { apis, setApis } = form
  const lost = useLostKeys()
  const { list: found } = useDetectedApis()
  // 没有供应商时直接摆出「加供应商」，不用再点一下
  const [adding, setAdding] = useState<'' | 'new' | 'found'>('')
  const [removing, setRemoving] = useState<ApiConfig>()
  const patch = (id: string, p: Partial<ApiConfig>) => setApis((l) => l.map((a) => (a.id === id ? { ...a, ...p } : a)))
  return (
    <Group title={t('供应商')} aside={<Step n={1} text={t('填密钥，读出能用的模型')} />}>
      {apis.map((a) => (
        <ProviderCard
          key={a.id}
          a={a}
          lost={lost.includes(a.id)}
          onChange={(p) => patch(a.id, p)}
          onRemove={() => setRemoving(a)}
        />
      ))}
      {adding || !apis.length ? (
        <AddProvider
          form={form}
          from={adding || 'new'}
          closable={apis.length > 0}
          onStored={() => setAdding((v) => v || 'new')}
          onDone={() => setAdding('')}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setAdding('new')}>
            <Plus className="h-3.5 w-3.5" />
            {t('加供应商')}
          </Button>
          {!!found?.length && (
            <Button variant="ghost" size="sm" onClick={() => setAdding('found')}>
              {t('从本机识别到 {n} 个', { n: found.length })}
            </Button>
          )}
        </div>
      )}
      {removing && (
        <RemoveProvider
          a={removing}
          form={form}
          onClose={() => setRemoving(undefined)}
          onRemove={() => {
            setApis((l) => l.filter((x) => x.id !== removing.id))
            setRemoving(undefined)
          }}
        />
      )}
    </Group>
  )
}

/** 组名旁边的「第 N 步」和一句话 */
export function Step({ n, text }: { n: number; text: string }) {
  return (
    <span className="font-normal tracking-normal text-subtle">
      · {t('第 {n} 步', { n })} · {text}
    </span>
  )
}

const DOT = { ok: 'bg-success', bad: 'bg-danger', warn: 'bg-warning', idle: 'bg-line-strong' }
const TEXT = { ok: 'text-subtle', bad: 'text-danger', warn: 'text-warning', idle: 'text-subtle' }

function ProviderCard({
  a,
  lost,
  onChange,
  onRemove,
}: {
  a: ApiConfig
  lost: boolean
  onChange: (p: Partial<ApiConfig>) => void
  onRemove: () => void
}) {
  const [open, setOpenState] = useState(() => cardOpen(a.id))
  const setOpen = (v: boolean) => {
    setOpenState(v)
    setCardOpen(a.id, v)
  }
  const state = providerState(a, lost, useLastTest(a))
  const balance = useBalance(a)
  const cli = apiCliName(a)
  return (
    <div data-provider={a.name}>
      <div className="flex items-center gap-3">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', DOT[state.tone])} />
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left"
        >
          <span className="max-w-full truncate text-prose font-medium">{a.name}</span>
          <span className="max-w-full truncate text-footnote text-subtle">
            <span className={TEXT[state.tone]} title={state.detail}>
              {state.text}
            </span>
            {a.models.length > 0 && ` · ${t('{n} 个模型', { n: a.models.length })}`}
            {a.models.length > 0 && ` · ${cli ? t('由 {cli} 跑', { cli }) : t('没有能跑它的 Agent')}`}
          </span>
        </button>
        <span className="max-sm:hidden">
          <BalanceTag balance={balance} />
        </span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setOpen(!open)}
          aria-label={open ? t('收起 {name}', { name: a.name }) : t('编辑 {name}', { name: a.name })}
          className="shrink-0"
        >
          {open ? t('收起') : t('编辑')}
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
        </Button>
      </div>
      <Collapse open={open}>
        <ProviderEdit a={a} lost={lost} balance={balance} onChange={onChange} onRemove={onRemove} />
      </Collapse>
    </div>
  )
}

/** 删之前列出谁在用它：删掉以后这些地方会标红、要重新选，不会悄悄换成别家 */
function RemoveProvider({
  a,
  form,
  onClose,
  onRemove,
}: {
  a: ApiConfig
  form: ModelForm
  onClose: () => void
  onRemove: () => void
}) {
  const { agents } = useData()
  const uses = providerUses(a.id, form.settings, agents)
  const names = {
    tier: t('三档模型'),
    agent: t('角色'),
    fallback: t('备用顺序'),
    cli: t('绑着它的 Agent'),
  }
  const kinds = (['tier', 'agent', 'fallback', 'cli'] as const).filter((k) => uses.some((u) => u.kind === k))
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('删除供应商「{name}」？', { name: a.name })}
      description={
        uses.length
          ? t('这些地方在用它，删掉以后会标红，要重新选模型：')
          : t('接口地址、密钥和模型列表都会删掉，没有角色和对话设置在用它。')
      }
      extra={
        uses.length > 0 && (
          <ul className="flex flex-col gap-1 text-body">
            {kinds.map((k) => (
              <li key={k} className="flex gap-2">
                <span className="shrink-0 text-subtle">{names[k]}</span>
                <span className="min-w-0 break-words">
                  {uses
                    .filter((u) => u.kind === k)
                    .map((u) => u.label)
                    .join(t('、'))}
                </span>
              </li>
            ))}
          </ul>
        )
      }
      onConfirm={onRemove}
    />
  )
}
