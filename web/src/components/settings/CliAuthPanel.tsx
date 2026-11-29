import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/toast'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  User,
  X,
} from 'lucide-react'
import { getCli, type CliDefinition } from '@shared/clis'
import {
  API_PROTOCOL_LABEL,
  apiFits,
  apiForProtocol,
  apiProtocols,
  cliApiProtocol,
  type ApiConfig,
  type ApiProtocol,
} from '@shared/accounts'
import { apiBaseUrl } from '@shared/cli/api-vendors'
import type { CliAccounts, LoginJob, ProviderAuthCheck } from '@shared/schema'
import { api } from '@/lib/api'
import { DetectedApis } from './DetectedApis'
import { AiFixButton } from '@/components/ui/ai-fix'
import { loadCliModels } from '@/lib/cli-models'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { IconButton } from '@/components/ui/icon-button'
import { Card } from '@/components/ui/card'
import { Group, Row } from './parts'
import { t } from '@shared/i18n'

/**
 * CLI 的「登录方式」：账号（浏览器登录，可以存好几个账号随时切换）或 API（全局设置里配的接口和密钥）。
 * 两种方式的模型下拉各列各的，改完保存后马上重新读
 */
export function CliAuthPanel({
  def,
  mode,
  apiId,
  apiProtocol,
  writeConfig,
  apis,
  onMode,
  onApi,
  onProtocol,
  onWriteConfig,
  onGoApis,
  onAddApi,
}: {
  def: CliDefinition
  mode: 'account' | 'api'
  apiId: string
  /** 选的协议；空是没选过，按 cliApiProtocol 的默认 */
  apiProtocol: string
  /** 密钥也写进 Agent 自己的配置文件（CliSettings.apiWriteConfig） */
  writeConfig: boolean
  apis: ApiConfig[]
  onMode: (m: 'account' | 'api') => void
  onApi: (id: string) => void
  onProtocol: (p: ApiProtocol) => void
  onWriteConfig: (v: boolean) => void
  onGoApis: () => void
  onAddApi: (a: ApiConfig) => void
}) {
  const fitting = apis.filter((a) => apiFits(def.auth, a))
  const raw = fitting.find((a) => a.id === apiId)
  // 这个 Agent 实际会用的协议和地址：API 和 Agent 都支持的协议里选的那个
  const protocol = cliApiProtocol(def.auth, raw, apiProtocol)
  const cur = raw && protocol ? apiForProtocol(raw, protocol) : undefined
  const protocols = raw ? apiProtocols(raw).filter((p) => def.auth?.api?.protocols.includes(p)) : []
  const [updating, setUpdating] = useState(false)
  /** 更新：把选的 API 现在的地址、密钥和模型写进这个 Agent 自己的配置文件 */
  const update = async () => {
    setUpdating(true)
    try {
      await api.applyCliApi(def.id, { apiId, apiProtocol })
      toast.success(t('已把 API 更新到 {cli} 的配置', { cli: def.name }))
      // 写进配置文件后模型列表可能变了：重新读一次
      void loadCliModels(def.id, true).catch(() => {})
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setUpdating(false)
    }
  }
  return (
    <Group title={t('登录方式')}>
      <Row
        title={t('使用')}
        desc={mode === 'account' ? t('浏览器登录的账号，可存几个随时切换') : t('用「API 配置」里的接口地址和密钥')}
        hint={
          mode === 'api'
            ? t('密钥在面板启动 Agent 时用环境变量带过去，不写进 Agent 的配置文件；模型下拉优先从 Agent 读取。')
            : undefined
        }
        stack
      >
        <Segmented
          label={t('{cli} 登录方式', { cli: def.name })}
          value={mode}
          onChange={(v) => onMode(v as 'account' | 'api')}
          options={[{ id: 'account', label: t('账号') }, ...(def.auth?.api ? [{ id: 'api', label: 'API' }] : [])]}
        />
      </Row>
      {mode === 'api' ? (
        <Row
          title={t('API')}
          desc={t('{cli} 能用 {protocols} 协议的 API', {
            cli: def.name,
            protocols: (def.auth?.api?.protocols ?? []).map((p) => API_PROTOCOL_LABEL[p]).join(' / '),
          })}
          stack
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t('{cli} 用的 API', { cli: def.name })}
                value={cur?.id ?? ''}
                onChange={(e) => onApi(e.target.value)}
                options={[
                  { value: '', label: fitting.length ? t('选择一个 API') : t('还没有适用的 API') },
                  ...fitting.map((a) => ({ value: a.id, label: a.name })),
                ]}
                className="w-64"
              />
              {/* 一个 API 可以同时支持几种协议：选这个 Agent 用哪种，地址跟着换成那种协议的 */}
              {cur && (
                <Select
                  aria-label={t('{cli} 用的协议', { cli: def.name })}
                  title={
                    protocols.length > 1 ? undefined : t('这个 API 只有这一种协议是 {cli} 能用的', { cli: def.name })
                  }
                  value={protocol ?? ''}
                  disabled={protocols.length < 2}
                  onChange={(e) => onProtocol(e.target.value as ApiProtocol)}
                  options={protocols.map((p) => ({ value: p, label: API_PROTOCOL_LABEL[p] }))}
                  className="w-52"
                />
              )}
              {cur && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={updating}
                  title={t('按这个 API 现在的地址和模型更新 {cli} 的配置', { cli: def.name })}
                  onClick={() => void update()}
                >
                  {updating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {t('更新')}
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={onGoApis}>
                {t('管理 API')}
              </Button>
            </div>
            {cur ? (
              <p className="text-footnote leading-relaxed text-subtle">
                <span className="font-mono">{apiBaseUrl(cur) || t('默认地址')}</span>
                {' · '}
                {cur.models.length ? t('{n} 个模型', { n: cur.models.length }) : t('还没有填模型，去 API 配置里添加')}
              </p>
            ) : (
              <p className="text-footnote leading-relaxed text-warning">
                {fitting.length
                  ? t('还没选 API，现在会按 Agent 自己的登录运行')
                  : t('还没有适用的 API：到 API 配置里添加一个 {protocols} 协议的', {
                      protocols: (def.auth?.api?.protocols ?? []).map((p) => API_PROTOCOL_LABEL[p]).join(' / '),
                    })}
              </p>
            )}
            {/* 这个 CLI 自己配置里的 API：存进全局列表后直接选用 */}
            <DetectedApis
              apis={apis}
              cli={def.id}
              filter={(d) => apiFits(def.auth, d.api)}
              onAdd={onAddApi}
              onSaved={(a) => onApi(a.id)}
              selected={raw?.id}
            />
          </div>
        </Row>
      ) : (
        <AccountList def={def} />
      )}
      {/* 默认密钥只在启动时用环境变量带给 Agent；CLI 认配置里直接写的密钥时才给这个开关（定义里有 configEdits） */}
      {mode === 'api' && !!def.auth?.api?.configEdits.length && (
        <Row
          title={t('也写进配置文件')}
          desc={t('在终端里直接运行 {cli} 也能用这个 API', { cli: def.name })}
          hint={t(
            '关着时密钥只在面板启动 {cli} 时用环境变量带过去，{cli} 自己的配置文件里不留密钥，以前写进去的也会清掉。打开后会把地址和密钥写进 {cli} 的配置文件。',
            { cli: def.name },
          )}
        >
          <Switch
            checked={writeConfig}
            onCheckedChange={onWriteConfig}
            aria-label={t('{cli} 的 API 也写进配置文件', { cli: def.name })}
          />
        </Row>
      )}
    </Group>
  )
}

/** 账号：现在登录的、保存的几个账号、登录和登出 */
function AccountList({ def }: { def: CliDefinition }) {
  const [data, setData] = useState<CliAccounts>()
  const [busy, setBusy] = useState('')
  const [login, setLogin] = useState<LoginJob | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string }>()
  const load = useCallback(
    () =>
      api
        .accounts()
        .then((l) => setData(l.find((x) => x.cli === def.id)))
        .catch(() => {}),
    [def.id],
  )
  useEffect(() => {
    setData(undefined)
    setLogin(null)
    void load()
    // 页面里可能已经有进行中的登录（切走再回来）
    void api.loginStatus(def.id).then((j) => j?.status === 'running' && setLogin(j))
  }, [def.id, load])
  const refreshModels = () => loadCliModels(def.id, true).catch(() => {})

  // 登录中：每秒问一次进度
  const running = login?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(async () => {
      const j = await api.loginStatus(def.id).catch(() => null)
      if (!j) return
      setLogin(j)
      if (j.status !== 'running') {
        void load()
        if (j.status === 'done') {
          toast.success(t('已登录'))
          void refreshModels()
        }
      }
    }, 1000)
    return () => clearInterval(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [running, def.id, load])

  const run = async (key: string, fn: () => Promise<CliAccounts | void>, done?: string) => {
    setBusy(key)
    try {
      const r = await fn()
      if (r) setData(r)
      if (done) toast.success(done)
      void refreshModels()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const start = async () => {
    setBusy('login')
    try {
      setLogin(await api.loginStart(def.id))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  if (!data) return <Loader2 className="mx-auto my-6 h-4 w-4 animate-spin text-subtle" />
  const label = data.live.loggedIn ? data.live.label || t('已登录') : t('没有登录')
  return (
    <div className="flex flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-sel/40 p-3">
        <User className="h-4 w-4 shrink-0 text-subtle" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">{label}</p>
          <p className="text-footnote text-subtle">
            {data.live.loggedIn
              ? data.unsaved
                ? t('这个账号还没保存，保存后才能切换回来')
                : t('现在 {cli} 用的账号', { cli: def.name })
              : t('登录后 {cli} 才能用账号模式运行', { cli: def.name })}
          </p>
        </div>
        {data.unsaved && (
          <Button
            size="sm"
            variant="secondary"
            disabled={!!busy}
            onClick={() => run('save', () => api.saveAccount(def.id))}
          >
            {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {t('保存')}
          </Button>
        )}
        {data.canLogin && (
          <Button size="sm" disabled={!!busy || running} onClick={start}>
            {busy === 'login' || running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogIn className="h-3.5 w-3.5" />
            )}
            {data.live.loggedIn ? t('登录其他账号') : t('登录')}
          </Button>
        )}
        {data.live.loggedIn && (
          <Button
            size="sm"
            variant="danger-outline"
            disabled={!!busy || running}
            title={t('从 {cli} 里退出登录；账号会保存着，之后可以切换回来', { cli: def.name })}
            onClick={() => run('logout', () => api.logoutAccount(def.id), t('已登出'))}
          >
            {busy === 'logout' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
            {t('登出')}
          </Button>
        )}
      </div>
      {def.auth?.check && (
        <ProviderChecks def={def} stamp={`${data.live.label}|${data.accounts.find((a) => a.active)?.id ?? ''}`} />
      )}
      {def.auth?.accountNote && (
        <p className="rounded-xl bg-warning/8 px-3 py-2.5 text-footnote leading-relaxed">{def.auth.accountNote}</p>
      )}
      {login && <LoginProgress cli={def.id} job={login} onClose={() => setLogin(null)} />}
      {data.accounts.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={t('保存的账号')}>
          {data.accounts.map((a) => (
            <li
              key={a.id}
              className={cn(
                'group flex items-center gap-2 rounded-lg px-3 py-2',
                a.active ? 'bg-accent-soft' : 'hover:bg-sel/60',
              )}
            >
              <span
                className={cn(
                  'grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                  a.active ? 'border-accent bg-accent text-on-accent' : 'border-line-strong',
                )}
              >
                {a.active && <Check className="h-3 w-3" strokeWidth={3} />}
              </span>
              {renaming?.id === a.id ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const name = renaming.name
                    setRenaming(undefined)
                    void run('rename', () => api.renameAccount(def.id, a.id, name))
                  }}
                >
                  <Input
                    autoFocus
                    value={renaming.name}
                    maxLength={60}
                    onChange={(e) => setRenaming({ id: a.id, name: e.target.value })}
                    aria-label={t('账号名称')}
                    className="h-8 min-w-0 flex-1 text-body"
                  />
                  <Button size="icon-sm" type="submit" aria-label={t('保存名称')}>
                    <Check className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    type="button"
                    aria-label={t('取消')}
                    onClick={() => setRenaming(undefined)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{a.name}</span>
                    {a.email && a.email !== a.name && (
                      <span className="block truncate text-footnote text-subtle">{a.email}</span>
                    )}
                  </span>
                  {!a.active && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!!busy || running}
                      onClick={() =>
                        run(
                          `s:${a.id}`,
                          () => api.switchAccount(def.id, a.id),
                          t('已切换到「{name}」', { name: a.name }),
                        )
                      }
                    >
                      {busy === `s:${a.id}` && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {t('切换')}
                    </Button>
                  )}
                  <IconButton
                    size="sm"
                    reveal="hover"
                    icon={Pencil}
                    label={t('重命名 {name}', { name: a.name })}
                    title={t('重命名')}
                    onClick={() => setRenaming({ id: a.id, name: a.name })}
                  />
                  <IconButton
                    size="sm"
                    reveal="hover"
                    tone="danger"
                    icon={Trash2}
                    label={t('删除 {name}', { name: a.name })}
                    title={t('删除（只删除保存的，不影响 Agent 现在的登录）')}
                    onClick={() => run(`d:${a.id}`, () => api.deleteAccount(def.id, a.id))}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-footnote leading-relaxed text-subtle">
        {t('账号的登录凭据只保存在本机的数据目录里。切换账号只替换凭据，{cli} 的其他配置、Skill 和会话都不变。', {
          cli: def.name,
        })}
      </p>
    </div>
  )
}

/** 登录进行中：浏览器会自动打开；没打开就点链接，要粘贴授权码时在这里输入 */
/** CLI 自己的凭据检查不认识的原因原样显示，认识的换成一句话 */
const REASONS: Record<string, () => string> = {
  credentials_not_configured: () => t('没有配置凭据'),
  provider_not_found: () => t('没有这个提供方'),
  invalid_state: () => t('凭据或配置文件有问题'),
}

/**
 * 设置里用到的模型的提供方，凭据是否就绪：Pi 这类一个 CLI 接好几家的，账号登录了不代表每家都能用。
 * 登录、切换账号后（stamp 变了）重新查
 */
function ProviderChecks({ def, stamp }: { def: CliDefinition; stamp: string }) {
  const [list, setList] = useState<ProviderAuthCheck[]>()
  const [loading, setLoading] = useState(false)
  const load = useCallback(() => {
    setLoading(true)
    api
      .checkProviders(def.id)
      .then(setList)
      .catch((e) => toast.error((e as Error).message))
      .finally(() => setLoading(false))
  }, [def.id])
  // stamp 只用来在账号变化后触发重查
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => load(), [load, stamp])
  if (list && !list.length) return null
  return (
    <Card className="px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-2">
        <p className="flex-1 text-footnote font-medium">{t('设置里用到的提供方')}</p>
        <Button size="sm" variant="ghost" disabled={loading} onClick={load} aria-label={t('重新检查凭据')}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>
      {!list ? (
        <Loader2 className="my-1 h-3.5 w-3.5 animate-spin text-subtle" />
      ) : (
        <ul className="flex flex-col gap-1" aria-label={t('提供方凭据')}>
          {list.map((p) => (
            <li key={p.provider} className="flex items-center gap-2 text-footnote">
              {p.ready ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
              )}
              <span className="font-mono">{p.provider}</span>
              <span className="min-w-0 truncate text-subtle" title={p.reason}>
                {p.ready
                  ? p.authType
                    ? t('可以用（{type}）', { type: p.authType })
                    : t('可以用')
                  : (REASONS[p.reason ?? '']?.() ?? p.reason ?? p.status)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function LoginProgress({ cli, job, onClose }: { cli: string; job: LoginJob; onClose: () => void }) {
  const [code, setCode] = useState('')
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [job.output])
  const running = job.status === 'running'
  const askCode = running && /paste|code|粘贴|授权码/i.test(job.output)
  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-xl bg-sel/50 p-3 text-body',
        job.status === 'failed' && 'bg-danger/8',
        job.status === 'done' && 'bg-success/8',
      )}
    >
      <div className="flex items-center gap-2">
        {running ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-text" />
        ) : job.status === 'done' ? (
          <Check className="h-4 w-4 shrink-0 text-success" />
        ) : (
          <X className="h-4 w-4 shrink-0 text-danger" />
        )}
        <span className="min-w-0 flex-1 font-medium">
          {running
            ? t('正在登录：在打开的浏览器里完成登录')
            : job.status === 'done'
              ? t('登录成功')
              : t('登录没有完成')}
        </span>
        {job.status === 'failed' && (
          <AiFixButton
            variant="ghost"
            className="h-7 px-2 text-xs"
            issue={() => ({
              title: t('{cli} 登录没有完成', { cli: getCli(cli)?.name ?? cli }),
              error: job.error ?? '',
              output: job.output.slice(-12_000),
              topic: `cli:${cli}`,
            })}
          />
        )}
        {running ? (
          <Button size="sm" variant="ghost" onClick={() => void api.loginCancel(cli)}>
            {t('取消')}
          </Button>
        ) : (
          <Button size="icon-sm" variant="ghost" aria-label={t('关闭')} onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {running && job.url && (
        <a
          href={job.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex w-fit max-w-full items-center gap-1.5 text-accent-text hover:underline"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t('浏览器没有自动打开？点这里登录')}</span>
        </a>
      )}
      {askCode && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!code.trim()) return
            void api.loginInput(cli, code).catch((err) => toast.error((err as Error).message))
            setCode('')
          }}
        >
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t('粘贴浏览器里显示的授权码')}
            aria-label={t('授权码')}
            className="h-8 min-w-0 flex-1 font-mono text-footnote"
          />
          <Button size="sm" type="submit" disabled={!code.trim()}>
            {t('提交')}
          </Button>
        </form>
      )}
      {job.error && <p className="text-footnote leading-relaxed whitespace-pre-wrap text-danger">{job.error}</p>}
      {job.output.trim() && (
        <pre
          ref={box}
          className="max-h-28 overflow-auto rounded-lg bg-field px-2.5 py-2 font-mono text-caption leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]"
        >
          {job.output.trim()}
        </pre>
      )}
    </div>
  )
}
