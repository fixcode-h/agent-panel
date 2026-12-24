import { useEffect, useMemo, useState } from 'react'
import { Check, CircleAlert, CircleCheck, Download, Loader2, PlugZap, X } from 'lucide-react'
import {
  API_PROTOCOLS,
  API_PROTOCOL_LABEL,
  API_PROTOCOL_SHORT,
  apiProtocols,
  apiProvider,
  modelsForProtocols,
  type ApiConfig,
} from '@shared/accounts'
import { apiBaseUrl } from '@shared/cli/api-vendors'
import { t } from '@shared/i18n'
import { matchModel, type ModelCatalogEntry } from '@shared/models/catalog'
import { fmtTokens } from '@shared/models/limits'
import { api } from '@/lib/api'
import { probeTarget } from '@/lib/api-probe'
import { useModelCatalog } from '@/lib/model-catalog'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { AiFixButton } from '@/components/ui/ai-fix'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ChipGroup } from '@/components/ui/chip-group'
import { IconButton } from '@/components/ui/icon-button'
import { Input, Select } from '@/components/ui/input'
import { ApiSpeedTest } from '../ApiSpeedTest'
import { modelProtocolPatch, modelProtos, setKey, startModels, toggleModel } from './provider-ops'
import { readModels, rememberTest } from './provider-state'

/** 供应商的模型：测试连接、从接口读、一个模型一行（默认强度、映射、能用哪几种协议） */
export function ProviderModels({ a, onChange }: { a: ApiConfig; onChange: (p: Partial<ApiConfig>) => void }) {
  const catalog = useModelCatalog()
  const entries = catalog?.entries
  const [busy, setBusy] = useState<'' | 'read' | 'test'>('')
  const [probe, setProbe] = useState<{ ok: boolean; message: string }>()
  /** 「测试连接」用哪个模型测；空表示还没选，用模型列表的第一个 */
  const [probeModel, setProbeModel] = useState('')
  const [found, setFound] = useState<string[]>()
  const [draft, setDraft] = useState('')
  const protos = apiProtocols(a)
  const models = modelsForProtocols(a.models, protos)
  const canProbe = !!apiBaseUrl(a)
  const target = probeTarget(models, probeModel)
  const sig = JSON.stringify([a.protocol, a.baseUrl, a.endpoints, a.apiKey, a.authHeader])
  // 连接相关的字段一改，上一次的测试结果就过期了
  useEffect(() => setProbe(undefined), [sig])

  const run = async (kind: 'read' | 'test', work: () => Promise<string>) => {
    setBusy(kind)
    try {
      const message = await work()
      setProbe({ ok: true, message })
      if (kind === 'test') toast.success(message)
    } catch (e) {
      const message = (e as Error).message
      setProbe({ ok: false, message })
      toast.error(message)
    } finally {
      setBusy('')
    }
  }
  const fetchModels = () =>
    run('read', async () => {
      const list = await readModels(a)
      setFound(list)
      if (!a.models.length) onChange({ models: startModels(a, list, entries) })
      return t('连接可用，读到 {n} 个模型', { n: list.length })
    })
  // 选了模型就真的用这个模型发一次请求；一个模型都没有时退回只验证能列出模型
  const testConnection = () =>
    run('test', async () => {
      if (!target)
        return t('连接可用，读到 {n} 个模型（还没有选中的模型，这次只验证了连接）', { n: (await readModels(a)).length })
      try {
        await api.probeApiModel({ ...a, model: target })
      } catch (e) {
        rememberTest(a, { ok: false, message: (e as Error).message })
        throw e
      }
      const message = t('模型 {model} 可用', { model: target })
      rememberTest(a, { ok: true, message })
      return message
    })
  const addDraft = () => {
    const m = draft.trim()
    if (!m) return
    // 带别的协议后缀的模型不给加，免得加了又因为协议不匹配被隐藏
    if (!modelsForProtocols([m], protos).length) return void toast.error(t('模型名和当前协议不匹配'))
    if (!a.models.includes(m)) onChange({ models: [...a.models, m] })
    setDraft('')
  }
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-body font-medium">{t('可用的模型')}</span>
        {/* 用哪个模型测联通：默认是模型列表里的第一个，没有模型时提示先获取 */}
        <Select
          size="sm"
          aria-label={t('测试连接用的模型')}
          title={t('选中哪个模型，点「测试连接」就用它真的发一次请求')}
          className="w-44 font-mono text-footnote"
          value={target}
          options={
            models.length
              ? models.map((m) => ({ value: m, label: m }))
              : [{ value: '', label: t('先点「从接口获取」或手动填写模型') }]
          }
          disabled={!!busy || !models.length}
          onChange={(e) => {
            setProbeModel(e.target.value)
            // 换模型后上一次的结果就过期了，否则会把「模型 A 可用」误读成 B 也通过了
            setProbe(undefined)
          }}
        />
        <Button size="sm" variant="secondary" disabled={!!busy || !canProbe} onClick={() => void testConnection()}>
          {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
          {t('测试连接')}
        </Button>
        <Button size="sm" variant="secondary" disabled={!!busy || !canProbe} onClick={() => void fetchModels()}>
          {busy === 'read' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {t('从接口获取')}
        </Button>
      </div>
      {probe && <ProbeResult a={a} probe={probe} />}
      {models.length > 0 && (
        <div className="flex flex-col divide-y divide-line/70 rounded-lg bg-field/50 px-3">
          {models.map((m, i) => (
            <ModelRow key={m} a={a} m={m} first={!i} entries={entries ?? []} onChange={onChange} />
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          addDraft()
        }}
      >
        <Input
          size="sm"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={addDraft}
          placeholder={t('自己输入模型名，回车添加')}
          aria-label={t('添加模型')}
          spellCheck={false}
          className="w-56 font-mono text-footnote"
        />
        <span className="min-w-0 flex-1 text-caption text-subtle">
          {t('映射模型默认按模型名自动识别，改过就以你选的为准；发给 Agent 的仍然是这里的模型名。')}
        </span>
      </form>
      {found && <FoundModels a={a} found={found} onChange={onChange} onClose={() => setFound(undefined)} />}
      {/* 测速：各协议一小一大两个请求的首包，按结果给 Agent 挑快的协议 */}
      <ApiSpeedTest a={a} model={target} disabled={!!busy || !canProbe} />
    </div>
  )
}

/** 连接结果：失败的能直接交给 AI 看 */
export function ProbeResult({ a, probe }: { a: ApiConfig; probe: { ok: boolean; message: string } }) {
  const Icon = probe.ok ? CircleCheck : CircleAlert
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg px-2.5 py-2 text-footnote',
        probe.ok ? 'bg-success/8 text-success' : 'bg-danger/8 text-danger',
      )}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{probe.message}</span>
      {!probe.ok && (
        <AiFixButton
          variant="ghost"
          className="h-6 shrink-0 px-1.5 text-xs"
          label={t('AI 修复')}
          issue={() => ({
            title: t('API 连接失败：{name}', { name: a.name }),
            error: probe.message,
            context: [
              `API 名称：${a.name}`,
              `协议：${apiProtocols(a).join(', ')}（读模型、测试连接用 ${a.protocol}）`,
              `接口地址：${apiBaseUrl(a) || '（空）'}${a.baseUrl.trim() ? '' : '（留空时用厂家默认地址）'}`,
              `提供方 ID：${apiProvider(a)}`,
              `密钥：${a.apiKey ? '已填写' : '未填写'}`,
              `已选模型：${a.models.join(', ') || '（空）'}`,
            ].join('\n'),
            topic: 'api',
          })}
        />
      )}
    </div>
  )
}

/** 一个模型一行：默认思考强度、映射模型、能在哪几种协议下用 */
function ModelRow({
  a,
  m,
  first,
  entries,
  onChange,
}: {
  a: ApiConfig
  m: string
  /** 列表第一个：Agent 自己绑着这家、又没设默认模型时用它 */
  first: boolean
  entries: ModelCatalogEntry[]
  onChange: (p: Partial<ApiConfig>) => void
}) {
  const protos = apiProtocols(a)
  const mapOptions = useMemo(() => mapOptionsOf(a, m, entries), [a, m, entries])
  return (
    <div className="flex flex-col gap-1.5 py-2" data-provider-model={m}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {/* 模型名按自己的长度占位，映射模型的下拉填满剩下的；窄的时候两边一起收，模型名至少留几个字 */}
        <span
          title={first ? t('第一个是默认模型') : undefined}
          className="max-w-[45%] min-w-[6rem] shrink truncate font-mono text-footnote max-sm:max-w-none max-sm:flex-1"
        >
          {m}
        </span>
        <IconButton
          icon={X}
          label={t('移除 {name}', { name: m })}
          onClick={() => onChange(toggleModel(a, m))}
          className="sm:order-last"
        />
        <label className="flex shrink-0 items-center gap-1.5 text-footnote text-subtle">
          {t('默认思考强度')}
          <Select
            aria-label={t('{model} 的默认思考强度', { model: m })}
            className="h-7 w-24 text-footnote"
            value={a.modelEfforts[m] ?? ''}
            options={effortOptionsOf(a, m, entries)}
            onChange={(e) => onChange({ modelEfforts: setKey(a.modelEfforts, m, e.target.value) })}
          />
        </label>
        <label className="flex min-w-[9rem] flex-1 items-center gap-1.5 text-footnote text-subtle">
          <span className="shrink-0">{t('映射模型')}</span>
          <Select
            aria-label={t('{model} 的映射模型', { model: m })}
            className="h-7 min-w-0 flex-1 font-mono text-footnote"
            value={a.modelMap[m] ?? ''}
            options={mapOptions}
            onChange={(e) => onChange({ modelMap: setKey(a.modelMap, m, e.target.value) })}
          />
        </label>
      </div>
      {/* 只支持一种协议的没得选，不占一行 */}
      {protos.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-footnote text-subtle">
          <span>{t('可用的协议')}</span>
          {API_PROTOCOLS.filter((p) => protos.includes(p)).map((p) => (
            <span key={p} title={API_PROTOCOL_LABEL[p]}>
              <Checkbox
                checked={modelProtos(a, m).includes(p)}
                onChange={(v) => {
                  const next = modelProtocolPatch(a, m, p, v)
                  if (next) onChange(next)
                  else toast.error(t('每个模型至少要留一种协议，不用的模型直接移除'))
                }}
                label={<span className="text-footnote text-muted">{API_PROTOCOL_SHORT[p]}</span>}
                ariaLabel={t('{model} 在 {protocol} 下可用', { model: m, protocol: API_PROTOCOL_LABEL[p] })}
                className="items-center"
              />
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/** 从接口读到的全部模型：勾选要用的 */
function FoundModels({
  a,
  found,
  onChange,
  onClose,
}: {
  a: ApiConfig
  found: string[]
  onChange: (p: Partial<ApiConfig>) => void
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const shown = useMemo(
    () => found.filter((m) => m.toLowerCase().includes(filter.trim().toLowerCase())),
    [found, filter],
  )
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-field/50 p-2.5">
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('在 {n} 个模型里搜索', { n: found.length })}
          aria-label={t('搜索模型')}
          className="min-w-0 flex-1 text-footnote"
        />
        <Button size="sm" variant="ghost" onClick={() => onChange({ models: [...new Set([...a.models, ...shown])] })}>
          {t('添加全部')}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={t('收起')} onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {shown.length ? (
        // 模型名是 id，用等宽字；小块里的按钮继承字体
        <ChipGroup
          multiple
          size="sm"
          label={t('读到的模型')}
          className="max-h-44 overflow-y-auto font-mono"
          options={shown.map((m) => ({
            id: m,
            label: m,
            icon: a.models.includes(m) ? <Check className="h-3 w-3" strokeWidth={3} /> : undefined,
          }))}
          value={shown.filter((m) => a.models.includes(m))}
          onChange={(next) => {
            const m = shown.find((x) => next.includes(x) !== a.models.includes(x))
            if (m) onChange(toggleModel(a, m))
          }}
        />
      ) : (
        <span className="text-footnote text-subtle">{t('没有匹配的模型')}</span>
      )}
    </div>
  )
}

/**
 * 映射下拉：最上面是「自动识别」和识别到的那个模型，接着是这个厂家的其他模型，最后按厂家列出目录里的全部模型，
 * 识别错了（认成别家、或者根本没认出来）也能直接选到正确的模型
 */
function mapOptionsOf(a: ApiConfig, m: string, entries: ModelCatalogEntry[]) {
  const current = a.modelMap[m] ?? ''
  const auto = matchModel(m, { entries, protocol: a.protocol })?.entry.id ?? ''
  const vendor = (matchModel(m, { entries })?.entry.vendor ?? '').toLowerCase()
  const opt = (e: ModelCatalogEntry, group: string) => ({
    value: e.id,
    label: `${e.id} · ${fmtTokens(e.context)} / ${fmtTokens(e.maxOutput)}`,
    group,
  })
  const best = entries.find((e) => e.id === auto)
  const rest = entries.filter((e) => e.id !== auto)
  const same = vendor ? rest.filter((e) => e.vendor.toLowerCase() === vendor) : []
  const others = rest.filter((e) => !same.includes(e))
  const list = [
    { value: '', label: auto ? t('自动识别（{model}）', { model: auto }) : t('自动识别'), group: '' },
    ...(best ? [opt(best, t('最匹配'))] : []),
    ...same.map((e) => opt(e, e.vendor)),
    // 其余厂家按厂家名分组、组内保持目录顺序
    ...[...others]
      .sort((x, y) => x.vendor.localeCompare(y.vendor))
      .map((e) => opt(e, t('全部模型 · {vendor}', { vendor: e.vendor }))),
  ]
  // 目录变了、已选的值不在里面时也要能显示
  return current && !list.some((o) => o.value === current) ? [...list, { value: current, label: current }] : list
}

/** 默认思考强度：映射到的模型优先，没设映射时用自动识别到的模型 */
function effortOptionsOf(a: ApiConfig, m: string, entries: ModelCatalogEntry[]) {
  const efforts = matchModel(a.modelMap[m] || m, { entries, protocol: a.protocol })?.entry.efforts ?? []
  const current = a.modelEfforts[m] ?? ''
  // 目录变了、已选的值不在里面时也要能显示
  const list = current && !efforts.includes(current) ? [...efforts, current] : efforts
  return [{ value: '', label: t('模型默认') }, ...list.map((e) => ({ value: e, label: e }))]
}
