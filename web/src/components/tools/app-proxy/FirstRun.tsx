import { useState, type ReactNode } from 'react'
import { Check, Download, House, Link2, Waypoints } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { parseStaticLine, parseStaticLines, type StaticLine } from '@shared/tools/app-proxy/static-ip'
import { call } from '@/lib/api/call'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner, StatusPill } from '@/components/ui/status-pill'
import { ToolFrame } from '../frame/ToolFrame'
import { Dot } from './bits'
import { ProgramPicker, type Picked } from './ProgramPicker'
import { StaticAdd } from './StaticAdd'
import { SetupJob } from './Setup'
import { pageActions, type AppProxyPage } from './use-app-proxy'
import { place, proxyLook, statusOf } from './view'

/** 第一次用：装组件 → 加代理 → 选程序，三步都在一页上，做完就进正式的页面 */
export function FirstRun({ page, o, onDone }: { page: AppProxyPage; o: AppProxyOverview; onDone: () => void }) {
  const act = pageActions(page)
  const [picked, setPicked] = useState<Picked[]>([])
  const [error, setError] = useState('')
  const { capture, job } = o
  const installed = capture.state !== 'missing'
  const hasProxy = o.config.proxies.length > 0
  const now = !installed ? 1 : !hasProxy ? 2 : 3
  const adding = page.busy.includes('add')
  const start = async () => {
    setError('')
    if (await page.run('add', () => call(C.appProxyAddPrograms, { body: { items: picked, via: '' } }), setError))
      onDone()
  }
  return (
    <ToolFrame notice={o.configNotice} status={<StatusPill tone="idle">{t('还没设置')}</StatusPill>}>
      <div className="min-h-0 flex-1 md:overflow-auto" data-app-proxy-first={String(now)}>
        <Step
          n={1}
          state={installed ? 'done' : 'now'}
          title={t('装接管组件')}
          aside={
            installed && (
              <span className="text-footnote text-subtle">
                {t('{name} {version}，已安装', { name: capture.engine, version: capture.version })}
              </span>
            )
          }
        >
          {!capture.supported ? (
            t('现在只支持 Windows：把某个程序的连接单独转走，要用到系统驱动，别的系统还没做。')
          ) : installed && !job && !capture.detail ? (
            t('选进来的程序，全部流量由它转进代理。它跟着 Windows 启动，面板关着也照样走代理。')
          ) : (
            <>
              <p>
                {capture.detail ||
                  t(
                    '它把选中程序的全部流量转进代理：装一个网络驱动（WinpkFilter）、按程序转发的 ProxiFyre 和两个跟着 Windows 启动的服务。Windows 会弹一次管理员确认，之后不用再点；随时可以在这里卸干净。',
                  )}
              </p>
              {job ? (
                <SetupJob page={page} job={job} className="mt-4" />
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  className="mt-4"
                  disabled={page.busy.includes('install')}
                  onClick={() => void act.install()}
                >
                  <Download className="h-3.5 w-3.5" />
                  {installed ? t('重新安装') : t('安装')}
                </Button>
              )}
            </>
          )}
        </Step>
        <Step n={2} state={hasProxy ? 'done' : now === 2 ? 'now' : 'later'} title={t('加代理')}>
          <ProxyStep page={page} o={o} disabled={now < 2} />
        </Step>
        <Step n={3} state={now === 3 ? 'now' : 'later'} title={t('选程序')}>
          {t('选进来的程序，全部流量从上面的代理出去；别的程序照常上网。')}
          {now === 3 && (
            <>
              <ProgramPicker
                className="mt-3 h-[26rem]"
                picked={picked}
                onPick={setPicked}
                existing={o.config.programs}
              />
              {error && <p className="mt-3 text-footnote text-danger">{error}</p>}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button size="sm" variant="primary" disabled={!picked.length || adding} onClick={() => void start()}>
                  {adding && <Spinner />}
                  {picked.length ? t('让这 {n} 个走代理', { n: picked.length }) : t('开始走代理')}
                </Button>
                <span className="text-footnote text-subtle">{t('加好后把它们关掉重开一次')}</span>
              </div>
            </>
          )}
        </Step>
      </div>
      <p className="flex shrink-0 items-center gap-2 border-t px-4 py-3 text-footnote text-muted md:px-5">
        <Waypoints className="h-3.5 w-3.5 shrink-0" />
        {t('选进来的程序全部从代理出去。哪个不想走代理了，从名单移除就恢复直接上网。')}
      </p>
    </ToolFrame>
  )
}

function ProxyStep({ page, o, disabled }: { page: AppProxyPage; o: AppProxyOverview; disabled: boolean }) {
  const [url, setUrl] = useState('')
  const [subError, setSubError] = useState('')
  const [line, setLine] = useState('')
  const [bad, setBad] = useState(false)
  const [form, setForm] = useState<{ start?: StaticLine; lines?: ReturnType<typeof parseStaticLines> }>()
  const reading = page.busy.includes('sub')
  const addSub = async () => {
    setSubError('')
    const done = await page.run(
      'sub',
      () => call(C.appProxyAddSub, { body: { url: url.trim(), name: '' } }),
      setSubError,
    )
    if (done) setUrl('')
  }
  const openStatic = () => {
    const start = parseStaticLine(line)
    setBad(!start && !!line.trim())
    if (!start && line.trim()) return
    setLine('')
    setForm({ start: start ?? undefined })
  }
  return (
    <>
      {t('订阅和静态 IP 填一个就能用。两个都填：先走订阅节点，再统一从静态 IP 出去。')}
      {o.config.proxies.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2" data-app-proxy-added="">
          {o.config.proxies.map((p) => {
            const look = proxyLook(o, p)
            const Icon = p.kind === 'sub' ? Link2 : House
            const s = statusOf(o, p.id)
            return (
              <li key={p.id} className="flex items-center gap-2 rounded-lg bg-sel/50 px-3 py-2 text-fg">
                <Icon className="h-4 w-4 text-muted" />
                <span className="font-medium">{p.name}</span>
                <span className="flex items-center gap-1.5 text-footnote text-muted">
                  <Dot tone={look.tone} />
                  {p.kind === 'sub' ? t('{n} 个节点', { n: o.nodes[p.id]?.length ?? 0 }) : place(s.exit) || look.label}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <div className="mt-4 grid gap-5 @4xl:grid-cols-2">
        <Way icon={Link2} title={t('订阅地址')} note={t('机场给的 Clash、mihomo 或 v2ray 订阅都认得')} error={subError}>
          <Input
            size="sm"
            value={url}
            disabled={disabled}
            onChange={(e) => {
              setUrl(e.target.value)
              setSubError('')
            }}
            onKeyDown={(e) => e.key === 'Enter' && url.trim() && !reading && void addSub()}
            placeholder="https://…"
            className="min-w-0 flex-1 font-mono"
            spellCheck={false}
            aria-label={t('订阅地址')}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || !url.trim() || reading}
            onClick={() => void addSub()}
          >
            {reading && <Spinner />}
            {reading ? t('正在读取') : t('读取节点')}
          </Button>
        </Way>
        <Way
          icon={House}
          title={t('静态 IP')}
          note={t('整行粘贴，自动拆开；SOCKS5 还是 HTTP 自动认。有好几个就一起粘贴')}
          error={bad ? t('这一行拆不开，检查一下写法') : ''}
        >
          <Input
            size="sm"
            value={line}
            disabled={disabled}
            onChange={(e) => {
              setLine(e.target.value)
              setBad(false)
            }}
            onPaste={(e) => {
              // 单行输入框会把换行吃掉，好几行粘在一起就拆不开了
              const lines = parseStaticLines(e.clipboardData.getData('text'))
              if (lines.list.length < 2) return
              e.preventDefault()
              setForm({ lines })
            }}
            onKeyDown={(e) => e.key === 'Enter' && openStatic()}
            placeholder={t('IP:端口:账号:密码')}
            className="min-w-0 flex-1 font-mono"
            spellCheck={false}
            aria-label={t('静态 IP')}
          />
          <Button size="sm" variant="secondary" disabled={disabled} onClick={openStatic}>
            {line.trim() ? t('检测并添加') : t('手动填')}
          </Button>
        </Way>
      </div>
      {form && <StaticAdd page={page} o={o} start={form.start} lines={form.lines} onClose={() => setForm(undefined)} />}
    </>
  )
}

function Way({
  icon: Icon,
  title,
  note,
  error,
  children,
}: {
  icon: typeof Link2
  title: string
  note: string
  error: string
  children: ReactNode
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h4 className="flex items-center gap-2 text-body font-semibold text-fg">
        <Icon className="h-4 w-4 text-muted" />
        {title}
      </h4>
      <div className="flex gap-2">{children}</div>
      <p className={cn('text-footnote', error ? 'text-danger' : 'text-subtle')}>{error || note}</p>
    </section>
  )
}

function Step({
  n,
  state,
  title,
  aside,
  children,
}: {
  n: number
  state: 'done' | 'now' | 'later'
  title: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      className={cn('@container flex gap-4 border-b px-4 py-6 md:px-6', state === 'later' && 'opacity-60')}
      data-app-proxy-step={`${n}-${state}`}
    >
      <span
        className={cn(
          'grid h-7 w-7 shrink-0 place-items-center rounded-full text-body font-semibold',
          { done: 'bg-success/15 text-success', now: 'bg-primary text-on-primary', later: 'bg-sel text-muted' }[state],
        )}
      >
        {state === 'done' ? <Check className="h-4 w-4" strokeWidth={2.5} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 flex-wrap items-center gap-x-3">
          <h3 className="text-heading font-semibold">{title}</h3>
          {aside}
        </div>
        <div className="mt-1 text-body text-muted">{children}</div>
      </div>
    </section>
  )
}
