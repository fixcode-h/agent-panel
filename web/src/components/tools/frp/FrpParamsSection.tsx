import { ArrowRight, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { configError, mappingError } from '@shared/tools/frp/config'
import type { FrpMapping } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Field, Input, Select } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { PaneSection } from '../frame/ToolFrame'
import type { FrpPage } from './use-frp'

/** 映射一行分两组：左边开关、名称、协议，右边「服务器端口 → 本机地址:端口」。两组的基准宽加起来 552px，
 *  栏窄于它时右边那组折到第二行、表头收起；基准宽保证「192.168.1.20」这样的地址写得全 */
const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2'
const LEFT = 'flex min-w-0 flex-[0.5_1_13.25rem] items-center gap-2'
const RIGHT = 'flex min-w-0 flex-[2_1_20.5rem] items-center gap-2'

const num = (s: string, fallback: number) => {
  const n = Number.parseInt(s, 10)
  return Number.isFinite(n) ? n : fallback
}

/** 下一个没用过的 id 和服务器端口 */
function nextMapping(ms: FrpMapping[], start: number, end: number): FrpMapping {
  let i = 1
  while (ms.some((m) => m.id === `m${i}`)) i++
  let port = start
  while (port < end && ms.some((m) => m.remotePort === port)) port++
  return { id: `m${i}`, name: '', type: 'tcp', localIP: '127.0.0.1', localPort: 80, remotePort: port, enabled: true }
}

/** 端口映射：云服务器上的哪个端口转到这台电脑（或局域网里别的机器）的哪个端口 */
export function FrpMappingsSection({ page }: { page: FrpPage }) {
  const { data, draft, patch } = page
  if (!data || !draft) return null
  const setMapping = (id: string, fn: (m: FrpMapping) => FrpMapping) =>
    patch((c) => ({ ...c, mappings: c.mappings.map((m) => (m.id === id ? fn(m) : m)) }))

  return (
    <PaneSection
      title={t('端口映射')}
      hint={t('改映射不用同步，frpc 重连就生效')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={draft.mappings.length >= 20}
          onClick={() =>
            patch((c) => ({ ...c, mappings: [...c.mappings, nextMapping(c.mappings, c.portStart, c.portEnd)] }))
          }
        >
          <Plus className="h-3.5 w-3.5" />
          {t('加一条')}
        </Button>
      }
      data-frp-mappings=""
    >
      <div className="flex flex-col gap-3 @min-[552px]:gap-2">
        {draft.mappings.length > 0 && (
          <div className="hidden gap-x-3 text-xs text-muted @min-[552px]:flex" aria-hidden>
            <div className={LEFT}>
              <span className="w-[34px]" />
              <span className="flex-1">{t('名称')}</span>
              <span className="w-[4.75rem]">{t('协议')}</span>
            </div>
            <div className={RIGHT}>
              <span className="w-16">{t('服务器端口')}</span>
              <span className="w-3.5" />
              <span className="flex-1">{t('本机地址')}</span>
              <span className="w-16">{t('本机端口')}</span>
              <span className="w-7" />
            </div>
          </div>
        )}
        {draft.mappings.map((m) => {
          const merr = mappingError(m, draft)
          const st = data.mappingStates[m.id]
          return (
            <div key={m.id} className="flex flex-col gap-1" data-frp-mapping={m.id}>
              <div className={ROW}>
                <div className={LEFT}>
                  <Switch
                    checked={m.enabled}
                    aria-label={t('启用这条映射')}
                    onCheckedChange={(v) => setMapping(m.id, (x) => ({ ...x, enabled: v }))}
                  />
                  <div className="min-w-0 flex-1">
                    <Input
                      size="sm"
                      aria-label={t('名称')}
                      placeholder={t('名称')}
                      value={m.name}
                      onChange={(e) => setMapping(m.id, (x) => ({ ...x, name: e.target.value }))}
                    />
                  </div>
                  <div className="w-[4.75rem] shrink-0">
                    <Select
                      size="sm"
                      aria-label={t('协议')}
                      value={m.type}
                      onChange={(e) =>
                        setMapping(m.id, (x) => ({ ...x, type: e.target.value === 'udp' ? 'udp' : 'tcp' }))
                      }
                      options={[
                        { value: 'tcp', label: 'TCP' },
                        { value: 'udp', label: 'UDP' },
                      ]}
                    />
                  </div>
                </div>
                <div className={RIGHT}>
                  <Input
                    size="sm"
                    inputMode="numeric"
                    aria-label={t('服务器端口')}
                    title={t('服务器端口')}
                    value={String(m.remotePort)}
                    onChange={(e) => setMapping(m.id, (x) => ({ ...x, remotePort: num(e.target.value, x.remotePort) }))}
                    className="w-16 shrink-0 font-mono"
                  />
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />
                  <Input
                    size="sm"
                    aria-label={t('本机地址')}
                    title={t('本机地址：127.0.0.1 是这台电脑，也可以填局域网里别的机器')}
                    value={m.localIP}
                    onChange={(e) => setMapping(m.id, (x) => ({ ...x, localIP: e.target.value.trim() }))}
                    className="min-w-0 flex-1 font-mono"
                  />
                  <Input
                    size="sm"
                    inputMode="numeric"
                    aria-label={t('本机端口')}
                    title={t('本机端口')}
                    value={String(m.localPort)}
                    onChange={(e) => setMapping(m.id, (x) => ({ ...x, localPort: num(e.target.value, x.localPort) }))}
                    className="w-16 shrink-0 font-mono"
                  />
                  <IconButton
                    icon={Trash2}
                    size="sm"
                    label={t('删掉这条映射')}
                    onClick={() => patch((c) => ({ ...c, mappings: c.mappings.filter((x) => x.id !== m.id) }))}
                  />
                </div>
              </div>
              {merr ? (
                <span className="pl-[42px] text-caption text-danger">{merr}</span>
              ) : st && !st.ok && st.error ? (
                <span className="pl-[42px] text-caption text-warning">{st.error}</span>
              ) : null}
            </div>
          )
        })}
        {!draft.mappings.length && (
          <p className="text-caption text-subtle">{t('还没有映射。加一条远程桌面：本机端口 3389。')}</p>
        )}
      </div>
    </PaneSection>
  )
}

/** frps 参数（连接端口、端口段、TLS、令牌）：改了要「同步参数」才到服务器 */
export function FrpParamsSection({ page }: { page: FrpPage }) {
  const { data, draft, patch, busy, run } = page
  if (!data || !draft) return null
  const err = draft.host ? configError(draft) : ''
  return (
    <PaneSection
      title={t('连接参数')}
      hint={t('改了要点「同步参数」，服务器那边才生效')}
      className="gap-4"
      data-frp-params=""
    >
      <div className="grid gap-4 @sm:grid-cols-3">
        <Field label={t('frpc 连接端口')} tip={t('本机 frpc 连云服务器用的端口，安全组要对所有地址放行')}>
          <Input
            inputMode="numeric"
            value={String(draft.bindPort)}
            onChange={(e) => patch((c) => ({ ...c, bindPort: num(e.target.value, c.bindPort) }))}
            className="font-mono"
          />
        </Field>
        <Field label={t('映射端口段开始')}>
          <Input
            inputMode="numeric"
            value={String(draft.portStart)}
            onChange={(e) => patch((c) => ({ ...c, portStart: num(e.target.value, c.portStart) }))}
            className="font-mono"
          />
        </Field>
        <Field label={t('映射端口段结束')} tip={t('服务器只放行这一段端口：令牌泄露了别人也开不出别的端口')}>
          <Input
            inputMode="numeric"
            value={String(draft.portEnd)}
            onChange={(e) => patch((c) => ({ ...c, portEnd: num(e.target.value, c.portEnd) }))}
            className="font-mono"
          />
        </Field>
      </div>
      {err && <p className="text-caption text-danger">{err}</p>}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-body">
          <Switch
            checked={draft.tls}
            onCheckedChange={(v) => patch((c) => ({ ...c, tls: v }))}
            aria-label={t('强制 TLS 加密')}
          />
          {t('强制 TLS 加密')}
        </label>
        <span className="flex items-center gap-2 text-body">
          {t('连接令牌')}
          <span className="font-mono text-muted">
            {data.secrets.tokenTail ? t('末 4 位 {tail}', { tail: data.secrets.tokenTail }) : t('部署时自动生成')}
          </span>
          {data.secrets.tokenTail && (
            <Button
              variant="link"
              className="text-caption"
              disabled={!!busy}
              title={t('换一个令牌：旧令牌马上作废，要再同步参数服务器才认新的')}
              onClick={() => void run('token', () => call(C.frpRegenToken, { body: {} }).then(page.setData), false)}
            >
              <RefreshCw className="h-3 w-3" />
              {t('换一个')}
            </Button>
          )}
        </span>
      </div>
    </PaneSection>
  )
}
