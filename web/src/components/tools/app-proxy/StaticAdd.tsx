import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AppProxyOverview, AppProxyProgram, StaticProxy } from '@shared/tools/app-proxy/schema'
import type { parseStaticLines, StaticLine } from '@shared/tools/app-proxy/static-ip'
import { call } from '@/lib/api/call'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Field, Select } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Spinner } from '@/components/ui/status-pill'
import { Dot } from './bits'
import { StaticForm, staticName, throughOptions } from './ProxyForms'
import type { AppProxyPage } from './use-app-proxy'
import { place } from './view'

type Lines = ReturnType<typeof parseStaticLines>
interface Props {
  page: AppProxyPage
  o: AppProxyOverview
  edit?: StaticProxy
  start?: StaticLine
  /** 第一次设置里粘贴了好几行 */
  lines?: Lines
  forProgram?: AppProxyProgram
  onClose: (id?: string) => void
}

/** 加静态 IP：平时填一个；粘贴进来好几行就换成一张表，一起检测、一起加 */
export function StaticAdd({ lines, ...p }: Props) {
  const [many, setMany] = useState(lines)
  if (many) return <StaticMany page={p.page} o={p.o} start={many} onClose={p.onClose} />
  return <StaticForm {...p} onMany={setMany} />
}

interface Row extends StaticLine {
  key: number
  state: 'wait' | 'run' | 'ok' | 'fail'
  note: string
}

/** 一次加好几个：挨个检测，通的直接加上，不通的留在表里写明原因，可以去掉或者照样加 */
function StaticMany({ page, o, start, onClose }: Pick<Props, 'page' | 'o' | 'onClose'> & { start: Lines }) {
  const [rows, setRows] = useState<Row[]>(() =>
    start.list.map((x, key) => ({ ...x, key, state: 'wait' as const, note: '' })),
  )
  const [through, setThrough] = useState(o.config.proxies.find((p) => p.kind === 'sub' && p.enabled)?.id ?? '')
  const [running, setRunning] = useState(false)
  // 关掉弹窗后，还没轮到的不再加
  const stopped = useRef(false)
  const last = useRef<string>(undefined)
  const patch = (key: number, p: Partial<Row>) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const left = rows.filter((r) => r.state !== 'ok')
  const failed = rows.filter((r) => r.state === 'fail')

  const addOne = async (r: Row, test: boolean) => {
    patch(r.key, { state: 'run', note: test ? t('正在检测') : t('正在添加') })
    const draft = {
      name: '',
      programs: [],
      host: r.host,
      port: r.port,
      user: r.user,
      password: r.password,
      protocol: r.protocol,
      through,
      exit: false,
    }
    try {
      const got = test ? await call(C.appProxyProbe, { body: { draft, id: '' } }) : undefined
      if (got && !got.ok) {
        const why = got.steps.find((s) => s.state === 'err')?.note
        return patch(r.key, { state: 'fail', note: why || t('没通') })
      }
      if (stopped.current) return
      let error = ''
      const next = await page.run(
        'static',
        () =>
          call(C.appProxyAddStatic, {
            body: { ...draft, name: staticName(got), protocol: got?.protocol || r.protocol },
          }),
        (e) => (error = e),
      )
      if (!next) return patch(r.key, { state: 'fail', note: error })
      last.current = next.config.proxies.at(-1)?.id
      patch(r.key, { state: 'ok', note: got ? place(got.exit) || t('已加上') : t('已加上') })
    } catch (e) {
      patch(r.key, { state: 'fail', note: (e as Error).message })
    }
  }
  const run = async (list: Row[], test: boolean) => {
    setRunning(true)
    for (const r of list) if (!stopped.current) await addOne(r, test)
    setRunning(false)
  }
  const close = () => {
    stopped.current = true
    onClose(last.current)
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && close()}
      title={t('添加 {n} 个静态 IP', { n: start.list.length })}
      size="md"
      footer={
        <>
          <span className="text-footnote text-subtle">{t('密码加密存在本机')}</span>
          <span className="flex-1" />
          <Button size="sm" variant={left.length ? 'ghost' : 'primary'} onClick={close}>
            {left.length ? (running ? t('停下') : t('取消')) : t('完成')}
          </Button>
          {failed.length > 0 && !running && (
            <Button size="sm" variant="secondary" onClick={() => void run(failed, false)}>
              {t('没通的也加上')}
            </Button>
          )}
          {left.length > 0 && (
            <Button size="sm" variant="primary" disabled={running} onClick={() => void run(left, true)}>
              {running && <Spinner />}
              {running ? t('正在检测') : failed.length ? t('再检测一次') : t('检测并添加 {n} 个', { n: left.length })}
            </Button>
          )}
        </>
      }
    >
      <Field label={t('先经过')} hint={t('加好后在程序的「线路」里选要走哪一个')}>
        <Select
          value={through}
          disabled={running}
          onChange={(e) => setThrough(e.target.value)}
          options={throughOptions(o.config)}
        />
      </Field>
      <ul className="-mx-2 flex max-h-80 flex-col overflow-y-auto" data-app-proxy-many="">
        {rows.map((r) => (
          <li key={r.key} data-many={r.state} className="flex min-h-10 items-center gap-3 rounded-lg px-2 py-1.5">
            {r.state === 'run' ? (
              <Spinner className="text-run" />
            ) : (
              <Dot tone={{ wait: 'idle', ok: 'ok', fail: 'err' }[r.state] as 'idle' | 'ok' | 'err'} className="mx-1" />
            )}
            <span className="shrink-0 font-mono text-footnote">{`${r.host}:${r.port}`}</span>
            <span className="min-w-0 truncate text-footnote text-subtle">{r.user}</span>
            <span
              className={cn(
                'ml-auto max-w-[50%] truncate text-right text-footnote',
                r.state === 'fail' ? 'text-danger' : 'text-muted',
              )}
              title={r.note}
            >
              {r.note}
            </span>
            <IconButton
              icon={X}
              label={t('不加这一个')}
              disabled={running || r.state === 'ok'}
              onClick={() => setRows((l) => l.filter((y) => y !== r))}
            />
          </li>
        ))}
      </ul>
      {start.bad.length > 0 && (
        <p className="text-footnote text-danger">
          {t('还有 {n} 行拆不开，没列进来，检查一下写法', { n: start.bad.length })}
        </p>
      )}
    </Modal>
  )
}
