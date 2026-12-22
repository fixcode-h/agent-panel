import { useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type {
  AppProxyConfig,
  AppProxyOverview,
  AppProxyProgram,
  ProbeResult,
  StaticDraft,
  StaticProxy,
  SubProxy,
} from '@shared/tools/app-proxy/schema'
import { parseStaticLine, parseStaticLines, type StaticLine } from '@shared/tools/app-proxy/static-ip'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Spinner } from '@/components/ui/status-pill'
import { StepLine } from './bits'
import type { AppProxyPage } from './use-app-proxy'
import { ms, place } from './view'

/** 「先经过」的选项：每个订阅一项，最后是直接连 */
export const throughOptions = (c: AppProxyConfig) => [
  ...c.proxies
    .filter((p) => p.kind === 'sub')
    .map((p) => ({ value: p.id, label: t('订阅「{name}」的节点', { name: p.name }) })),
  { value: '', label: t('不经过，直接连') },
]

/** 加订阅；edit 给了是换地址。读得出节点才算加上，读不出时原因写在输入框下面 */
export function SubForm({
  page,
  edit,
  onClose,
}: {
  page: AppProxyPage
  edit?: SubProxy
  onClose: (id?: string) => void
}) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const busy = page.busy.includes('sub')
  const ok = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(url.trim())
  const save = async () => {
    if (!ok || busy) return
    setError('')
    const o = await page.run(
      'sub',
      () =>
        edit
          ? call(C.appProxyPatchProxy, { params: { id: edit.id }, body: { url: url.trim() } })
          : call(C.appProxyAddSub, { body: { url: url.trim(), name: name.trim() } }),
      setError,
    )
    if (o) onClose(edit?.id ?? o.config.proxies.at(-1)?.id)
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && !busy && onClose()}
      title={edit ? t('换订阅地址') : t('添加订阅')}
      size="sm"
      footer={
        <>
          <span className="text-footnote text-subtle">{t('地址加密存在本机')}</span>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onClose()}>
            {t('取消')}
          </Button>
          <Button size="sm" variant="primary" disabled={!ok || busy} onClick={() => void save()}>
            {busy && <Spinner />}
            {busy ? t('正在读取节点') : edit ? t('换上') : t('添加')}
          </Button>
        </>
      }
    >
      <Field label={t('订阅地址')} hint={t('机场给的 Clash、mihomo 或 v2ray 订阅都认得')} error={error}>
        <Input
          autoFocus
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
          placeholder="https://…"
          className="font-mono"
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      {!edit && (
        <Field label={t('名字')}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('不填就用机场自己的名字')}
            maxLength={60}
          />
        </Field>
      )}
    </Modal>
  )
}

/** 没起名字时按出口的国家起；同一个国家的后加的那个，服务端会再带上地址 */
export const staticName = (r?: ProbeResult) =>
  r?.exit?.country ? t('静态 IP · {country}', { country: r.exit.country }) : ''

/** 加好后谁走它：统一出口、只给一个程序、先不用 */
const EXIT = 'exit'
const usedByOptions = (c: AppProxyConfig) => [
  { value: EXIT, label: t('全部程序（设成统一出口，单独指定过线路的除外）') },
  ...c.programs.map((a) => ({ value: a.id, label: t('只让「{name}」走它', { name: a.name }) })),
  { value: '', label: t('先加上，以后再选') },
]

const FIELDS = 'grid grid-cols-2 gap-3 sm:grid-cols-[1.5fr_0.7fr_1fr_1fr]'

/**
 * 加静态 IP；edit 给了是改已有的。粘贴服务商给的一行会自动拆开。
 * 点「添加」先从头到尾试一遍，没通时写明卡在哪一步，这时按钮变成「仍然添加」
 */
export function StaticForm({
  page,
  o,
  edit,
  start,
  forProgram,
  onMany,
  onClose,
}: {
  page: AppProxyPage
  o: AppProxyOverview
  edit?: StaticProxy
  /** 一开始就填好的（第一次设置里粘贴的那一行） */
  start?: StaticLine
  /** 从这个程序的线路上点进来的：它已经单独指定了线路时，默认只给它用 */
  forProgram?: AppProxyProgram
  /** 粘贴进来的不止一行 */
  onMany?: (lines: ReturnType<typeof parseStaticLines>) => void
  onClose: (id?: string) => void
}) {
  const [line, setLine] = useState('')
  const [bad, setBad] = useState(false)
  const [f, setF] = useState(() => ({
    host: edit?.host ?? start?.host ?? '',
    port: String(edit?.port ?? start?.port ?? ''),
    user: edit?.user ?? start?.user ?? '',
    password: start?.password ?? '',
    protocol: (edit?.protocol ?? start?.protocol ?? '') as StaticDraft['protocol'],
  }))
  const [through, setThrough] = useState(
    edit ? edit.through : (o.config.proxies.find((p) => p.kind === 'sub' && p.enabled)?.id ?? ''),
  )
  const [name, setName] = useState('')
  const [usedBy, setUsedBy] = useState(forProgram?.via ? forProgram.id : EXIT)
  const [probe, setProbe] = useState<ProbeResult>()
  const [error, setError] = useState('')
  const [testing, setTesting] = useState(false)
  const busy = testing || page.busy.includes('static')
  const port = /^\d{1,5}$/.test(f.port.trim()) ? Number(f.port) : 0
  const ready = !!f.host.trim() && port > 0 && port < 65536

  /** 改了哪一项，之前试的结果就不算数了 */
  const set = (patch: Partial<typeof f>) => {
    setF((x) => ({ ...x, ...patch }))
    setProbe(undefined)
    setError('')
  }
  const take = (text: string) => {
    const lines = parseStaticLines(text)
    if (onMany && lines.list.length > 1) {
      onMany(lines)
      return true
    }
    const got = parseStaticLine(text)
    setBad(!got && !!text.trim())
    if (!got) return false
    set({ ...got, port: String(got.port) })
    // 拆好就清空这一行：里面有密码，不留在页面上
    setLine('')
    return true
  }

  const draft = (protocol: StaticDraft['protocol']): StaticDraft => ({
    name: name.trim(),
    host: f.host.trim(),
    port,
    user: f.user.trim(),
    password: f.password,
    protocol,
    through,
    exit: usedBy === EXIT,
    programs: usedBy && usedBy !== EXIT ? [usedBy] : [],
  })
  const test = async () => {
    setTesting(true)
    setProbe(undefined)
    setError('')
    try {
      // 改已有的时换了服务器，协议可能也变了，都重新认一遍
      const r = await call(C.appProxyProbe, { body: { draft: draft(''), id: edit?.id ?? '' } })
      setProbe(r)
      return r
    } catch (e) {
      setError((e as Error).message)
      return undefined
    } finally {
      setTesting(false)
    }
  }
  const failed = !!probe && !probe.ok
  const save = async () => {
    const r = probe ?? (await test())
    // 刚试出来没通：先让人看到原因，再点一次才存
    if (!r || (!r.ok && !probe)) return
    const d = draft(r.protocol || f.protocol)
    const done = await page.run(
      'static',
      () =>
        edit
          ? call(C.appProxyPatchProxy, {
              params: { id: edit.id },
              body: {
                host: d.host,
                port: d.port,
                user: d.user,
                through: d.through,
                ...(d.protocol ? { protocol: d.protocol } : {}),
                ...(d.password ? { password: d.password } : {}),
              },
            })
          : call(C.appProxyAddStatic, { body: { ...d, name: d.name || staticName(r) } }),
      setError,
    )
    if (done) onClose(edit?.id ?? done.config.proxies.at(-1)?.id)
  }
  const verb = edit ? (failed ? t('仍然保存') : t('保存')) : failed ? t('仍然添加') : t('添加')
  return (
    <Modal
      open
      onOpenChange={(v) => !v && !busy && onClose()}
      title={edit ? t('改静态 IP') : t('添加静态 IP')}
      size="md"
      footer={
        <>
          <span className="text-footnote text-subtle">{t('密码加密存在本机')}</span>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onClose()}>
            {t('取消')}
          </Button>
          <Button size="sm" variant="secondary" disabled={!ready || busy} onClick={() => void test()}>
            {testing && <Spinner />}
            {testing ? t('正在检测') : probe ? t('再检测一次') : t('检测')}
          </Button>
          <Button
            size="sm"
            variant={failed ? 'secondary' : 'primary'}
            disabled={!ready || busy}
            onClick={() => void save()}
          >
            {verb}
          </Button>
        </>
      }
    >
      <Field
        label={t('粘贴服务商给的一行')}
        hint={
          edit
            ? t('IP:端口:账号:密码，自动拆到下面；SOCKS5 还是 HTTP 检测时自动认')
            : t('IP:端口:账号:密码，自动拆到下面；SOCKS5 还是 HTTP 检测时自动认。有好几个就一起粘贴，一行一个')
        }
        error={bad ? t('这一行拆不开，检查一下，或者在下面一项项填') : undefined}
      >
        <Input
          autoFocus={!edit && !start}
          value={line}
          onChange={(e) => {
            setLine(e.target.value)
            setBad(false)
          }}
          onPaste={(e) => {
            if (take(e.clipboardData.getData('text'))) e.preventDefault()
          }}
          onBlur={() => line && take(line)}
          onKeyDown={(e) => e.key === 'Enter' && line && take(line)}
          placeholder="203.0.113.24:443:user:password"
          className="font-mono"
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      <div className={FIELDS}>
        <Field label={t('地址')}>
          <Input
            size="sm"
            className="font-mono"
            value={f.host}
            onChange={(e) => set({ host: e.target.value })}
            spellCheck={false}
          />
        </Field>
        <Field label={t('端口')}>
          <Input
            size="sm"
            className="font-mono"
            inputMode="numeric"
            value={f.port}
            onChange={(e) => set({ port: e.target.value })}
          />
        </Field>
        <Field label={t('账号')}>
          <Input
            size="sm"
            className="font-mono"
            value={f.user}
            onChange={(e) => set({ user: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Field label={t('密码')}>
          <Input
            size="sm"
            className="font-mono"
            type="password"
            value={f.password}
            onChange={(e) => set({ password: e.target.value })}
            placeholder={edit ? t('不改就留空') : ''}
            autoComplete="new-password"
          />
        </Field>
      </div>
      <Field label={t('先经过')}>
        <Select
          value={through}
          onChange={(e) => {
            setThrough(e.target.value)
            setProbe(undefined)
          }}
          options={throughOptions(o.config)}
        />
      </Field>
      {!edit && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('谁走它')}>
            <Select value={usedBy} onChange={(e) => setUsedBy(e.target.value)} options={usedByOptions(o.config)} />
          </Field>
          <Field label={t('名字')}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('不填就按国家起')}
              maxLength={60}
            />
          </Field>
        </div>
      )}
      {(testing || probe || error) && (
        <ol
          className="flex flex-col gap-2.5 rounded-lg bg-sel/50 p-3.5"
          data-app-proxy-probe={probe ? String(probe.ok) : ''}
        >
          {testing && (
            <li className="flex items-center gap-2.5 text-body text-muted">
              <Spinner className="text-run" />
              {t('正在从头到尾试一遍，最多二十几秒')}
            </li>
          )}
          {error && <StepLine state="err">{error}</StepLine>}
          {probe && <ProbeSteps r={probe} host={f.host.trim()} />}
        </ol>
      )}
    </Modal>
  )
}

function ProbeSteps({ r, host }: { r: ProbeResult; host: string }) {
  const title = (id: ProbeResult['steps'][number]['id'], ok: boolean) => {
    if (id === 'node') return ok ? t('连上订阅节点') : t('订阅节点连不上')
    if (id === 'login') return ok ? t('账号密码正确，协议已认出') : t('静态 IP 用不了')
    return r.exit?.ip === host ? t('网站看到的 IP 就是它') : t('网站看到的是另一个 IP')
  }
  return (
    <>
      {r.steps.map((s) => (
        <StepLine key={s.id} state={s.state === 'skip' ? 'wait' : s.state} note={s.note}>
          {title(s.id, s.state === 'ok')}
        </StepLine>
      ))}
      {r.ok && (
        <StepLine state="ok" note={ms(r.ms)}>
          {place(r.exit) || t('能打开网站')}
        </StepLine>
      )}
    </>
  )
}
