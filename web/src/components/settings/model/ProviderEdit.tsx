import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Trash2, Unlink } from 'lucide-react'
import {
  API_PROTOCOLS,
  API_PROTOCOL_LABEL,
  apiEndpoint,
  apiProtocols,
  apiProvider,
  type ApiConfig,
  type ApiProtocol,
} from '@shared/accounts'
import { findVendor } from '@shared/cli/api-vendors'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { modelRef } from '@shared/providers/ref'
import { autoCli, clisForApi, modelProtocols } from '@shared/providers/route'
import { api } from '@/lib/api'
import { loadCliModels } from '@/lib/cli-models'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ComboInput, Input, Select } from '@/components/ui/input'
import { RunNote } from '@/components/ui/model-picker'
import { ApiKeyField } from '../ApiKeyField'
import { BalanceRow, type useBalance } from './ProviderBalance'
import { endpointPatch, vendorNames, vendorPatch } from './provider-ops'
import { ProviderModels } from './ProviderModels'

type Patch = (p: Partial<ApiConfig>) => void

/**
 * 一家供应商的全部设置（卡片上点「编辑」展开）：常改的排在上面（密钥、用哪个 Agent 跑、模型），
 * 接口地址、提供方 ID、并发这些收进「高级」；没绑厂家的必须自己填地址，地址直接摆在上面
 */
export function ProviderEdit({
  a,
  lost,
  balance,
  onChange,
  onRemove,
}: {
  a: ApiConfig
  /** 密钥存着但解不开了 */
  lost: boolean
  balance: ReturnType<typeof useBalance>
  onChange: Patch
  onRemove: () => void
}) {
  const vendor = findVendor(a.name)
  return (
    <div className="flex flex-col gap-5 pt-4 pb-1">
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
        <NameField a={a} onChange={onChange} />
        <Labeled label={t('密钥')}>
          <ApiKeyField value={a.apiKey} lost={lost} onChange={(apiKey) => onChange({ apiKey })} />
        </Labeled>
        {!vendor && <Endpoints a={a} onChange={onChange} className="sm:col-span-2" />}
        <Runner a={a} onChange={onChange} />
      </div>
      <BalanceRow a={a} balance={balance} />
      <ProviderModels a={a} onChange={onChange} />
      <details className="group/adv">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-body text-subtle transition-colors select-none hover:text-fg [&::-webkit-details-marker]:hidden">
          <span className="inline-block transition-transform group-open/adv:rotate-90">›</span>
          {t('高级')} · {t('接口地址、并发')}
        </summary>
        <div className="grid gap-x-5 gap-y-4 pt-3 sm:grid-cols-2">
          {vendor && <Endpoints a={a} onChange={onChange} className="sm:col-span-2" />}
          <AdvancedFields a={a} onChange={onChange} />
        </div>
      </details>
      <Footer a={a} onRemove={onRemove} />
    </div>
  )
}

/** 一个字段：小字标签在上、控件在下、说明在最下面。里面可能不止一个控件，用 div 不用 label（ui#6） */
function Labeled({
  label,
  note,
  className,
  children,
}: {
  label: string
  note?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <span className="text-footnote text-subtle">{label}</span>
      {children}
      {note && <span className="text-caption leading-relaxed text-subtle">{note}</span>}
    </div>
  )
}

/** 名称就是和内置厂家的绑定：绑着时不给直接改（改了就相当于换厂家），要改先解开 */
function NameField({ a, onChange }: { a: ApiConfig; onChange: Patch }) {
  /** 名称先存草稿，点「保存」才写进设置（改名称会改变写进 Agent 配置的 provider） */
  const [name, setName] = useState(a.name)
  // 别的标签页改了名称：这里没在改就跟着变，不然点「保存」会把旧名称存回去
  const lastName = useRef(a.name)
  useEffect(() => {
    const was = lastName.current
    lastName.current = a.name
    setName((n) => (n === was ? a.name : n))
  }, [a.name])
  const save = () => {
    const v = name.trim()
    if (!v) return
    onChange({ name: v })
    setName(v)
    toast.success(t('已保存'))
  }
  if (findVendor(a.name))
    return (
      <Labeled label={t('名称')}>
        <div className="flex h-9 items-center gap-2">
          <span className="truncate text-body font-medium">{a.name}</span>
          <span className="shrink-0 rounded-sm bg-accent-soft px-1.5 py-0.5 text-micro text-accent-text">
            {t('内置厂家')}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('清空厂家绑定，改成自定义 API')}
            title={t('清空厂家绑定，改成自定义 API（接口地址、密钥和模型都不动）')}
            onClick={() => {
              onChange({ name: t('自定义 API') })
              toast.success(t('已改成自定义 API，名称可以自己改了'))
            }}
          >
            <Unlink className="h-4 w-4" />
          </Button>
        </div>
      </Labeled>
    )
  return (
    <Labeled label={t('名称')}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <ComboInput
            value={name}
            maxLength={60}
            onChange={setName}
            onPick={(v) => {
              const p = vendorPatch(a, v)
              if (p) onChange(p)
            }}
            onKeyDown={(e) => e.key === 'Enter' && save()}
            suggestions={vendorNames().map((value) => ({
              value,
              label: Object.values(findVendor(value)!.urls)[0],
            }))}
            placeholder={t('选择厂家，或输入名称')}
            aria-label={t('API 名称')}
          />
        </div>
        <Button size="sm" variant="secondary" disabled={!name.trim() || name.trim() === a.name} onClick={save}>
          {t('保存')}
        </Button>
      </div>
    </Labeled>
  )
}

/** 没指定 Agent 的角色和对话用这家的模型时由谁跑：默认按协议配，也可以点名 */
function Runner({ a, onChange }: { a: ApiConfig; onChange: Patch }) {
  const model = a.models[0] ?? ''
  const auto = getCli(autoCli(modelProtocols(a, model))?.cli ?? '')?.name
  return (
    <Labeled label={t('用哪个 Agent 跑')} className="sm:col-span-2">
      <Select
        aria-label={t('用哪个 Agent 跑')}
        value={a.cli ?? ''}
        onChange={(e) => onChange({ cli: e.target.value || undefined })}
        options={[
          { value: '', label: auto ? t('自动（{cli}）', { cli: auto }) : t('自动') },
          ...clisForApi(a, model).map((id) => ({ value: id, label: getCli(id)?.name ?? id })),
        ]}
        className="sm:max-w-[280px]"
      />
      {model && <RunNote model={modelRef(a.id, model)} />}
    </Labeled>
  )
}

/** 一家可以同时支持几种协议，每种一个地址（留空用厂家的默认地址），密钥共用 */
function Endpoints({ a, onChange, className }: { a: ApiConfig; onChange: Patch; className?: string }) {
  const vendor = findVendor(a.name)
  const protos = apiProtocols(a)
  return (
    <Labeled
      label={t('协议和接口地址')}
      className={className}
      note={t('勾上这家支持的协议，密钥共用一个；读模型列表、测试连接用勾选的第一种。')}
    >
      {API_PROTOCOLS.map((p) => {
        const on = protos.includes(p)
        const hint = vendor?.urls[p] ?? ''
        const value = on ? apiEndpoint(a, p) : ''
        return (
          <div key={p} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Checkbox
              checked={on}
              // 最后一种不给取消：至少要支持一种协议
              disabled={on && protos.length === 1}
              onChange={(v) => onChange(endpointPatch(a, p, v ? '' : undefined))}
              label={<span className="text-body text-fg">{API_PROTOCOL_LABEL[p]}</span>}
              className="w-52 shrink-0 items-center"
            />
            <Input
              size="sm"
              value={value}
              disabled={!on}
              onChange={(e) => onChange(endpointPatch(a, p, e.target.value))}
              placeholder={on ? hint || 'https://api.example.com/v1' : t('没有勾选这种协议')}
              title={
                on && hint && !value.trim()
                  ? t('留空时用 {vendor} 的默认地址：{url}', { vendor: a.name, url: hint })
                  : undefined
              }
              spellCheck={false}
              aria-label={t('{protocol} 的接口地址', { protocol: API_PROTOCOL_LABEL[p] })}
              className="min-w-[14rem] flex-1 font-mono text-footnote"
            />
          </div>
        )
      })}
    </Labeled>
  )
}

function AdvancedFields({ a, onChange }: { a: ApiConfig; onChange: Patch }) {
  return (
    <>
      <Labeled
        label={t('提供方 ID')}
        note={t('写进 Agent 配置的 provider 名；留空时使用 {provider}，需要 provider 前缀的 Agent 也用它拼模型 ID。', {
          provider: apiProvider(a),
        })}
      >
        <Input
          size="sm"
          value={a.provider}
          onChange={(e) => onChange({ provider: e.target.value })}
          placeholder={t('留空时用 API 名称生成')}
          spellCheck={false}
          aria-label={t('提供方 ID')}
          className="font-mono"
        />
      </Labeled>
      <Labeled
        label={t('并发上限')}
        note={t(
          '用这个 API 同时在请求模型的对话、子对话和子任务最多几个，超过的排队，等前面的释放再开始；0 表示不限制。按 API 分别计算，停在等下一句、等子任务时不占名额。',
        )}
      >
        <Input
          size="sm"
          type="number"
          min={0}
          max={999}
          step={1}
          inputMode="numeric"
          value={String(a.maxConcurrent ?? 0)}
          onChange={(e) => {
            const n = Math.floor(Number(e.target.value))
            onChange({ maxConcurrent: Number.isFinite(n) ? Math.min(999, Math.max(0, n)) : 0 })
          }}
          aria-label={t('并发上限')}
          className="w-28 font-mono"
        />
      </Labeled>
      {apiProtocols(a).includes('anthropic' satisfies ApiProtocol) && (
        <Labeled label={t('密钥的发送方式')} className="sm:col-span-2">
          <Select
            size="sm"
            aria-label={t('密钥的发送方式')}
            value={a.authHeader}
            onChange={(e) => onChange({ authHeader: e.target.value as ApiConfig['authHeader'] })}
            options={[
              { value: 'x-api-key', label: 'x-api-key（ANTHROPIC_API_KEY）' },
              { value: 'bearer', label: 'Authorization: Bearer（ANTHROPIC_AUTH_TOKEN）' },
            ]}
            className="sm:max-w-[420px]"
          />
        </Labeled>
      )}
    </>
  )
}

function Footer({ a, onRemove }: { a: ApiConfig; onRemove: () => void }) {
  const [updating, setUpdating] = useState(false)
  /** 一键更新：把这家的当前设置写进正在用它的 Agent 配置文件 */
  const apply = async () => {
    setUpdating(true)
    try {
      const { clis } = await api.applyApi(a.id)
      if (!clis.length) toast.info(t('还没有 Agent 在用这个 API'))
      else {
        toast.success(t('已更新 {n} 个 Agent 的配置文件', { n: clis.length }))
        // 写进配置文件后模型列表可能变了：重新读一次
        void Promise.all(clis.map((id) => loadCliModels(id, true).catch(() => {})))
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setUpdating(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="ghost" className="text-danger hover:bg-danger/10" onClick={onRemove}>
        <Trash2 className="h-3.5 w-3.5" />
        {t('删除这家供应商')}
      </Button>
      <span className="flex-1" />
      <Button
        size="sm"
        variant="secondary"
        disabled={updating}
        onClick={() => void apply()}
        title={t('把现在的接口地址、密钥和模型写进正在用这个 API 的 Agent 配置文件')}
      >
        <RefreshCw className={cn('h-3.5 w-3.5', updating && 'animate-spin')} />
        {t('一键更新')}
      </Button>
    </div>
  )
}
