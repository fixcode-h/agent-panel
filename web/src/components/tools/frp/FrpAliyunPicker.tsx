import { useEffect, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AliyunServer, AliyunServerList } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { useNav } from '@/lib/data'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Select } from '@/components/ui/input'
import { Spinner } from '@/components/ui/status-pill'
import type { FrpPage } from './use-frp'

const KIND = { ecs: () => t('ECS 云服务器'), swas: () => t('轻量应用服务器') }

/**
 * 选阿里云时：从账号里列出 ECS 和轻量应用服务器，下拉选一台就把公网 IP 和实例填好（用户 2026-12-11）。
 * 调接口走「账号授权」里登录的阿里云 CLI，或下面填的 AccessKey；都没有时只给去登录的入口，IP 照样能手填
 */
export function FrpAliyunPicker({ page }: { page: FrpPage }) {
  const { openSettings } = useNav()
  const { data, draft, patch } = page
  const [list, setList] = useState<AliyunServerList | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const ready = !!data?.aliyunCli.authed || (!!data?.config.aliyun.accessKeyId && !!data.secrets.aliyunSecretTail)

  const load = (refresh = false) => {
    setLoading(true)
    setError('')
    call(C.frpAliyunServers, { body: { refresh } })
      .then(setList)
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    if (ready) load()
    // 能查了（登录完、填好 AccessKey）才查一次；之后靠「刷新」
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  if (!data || !draft) return null
  if (!ready)
    return (
      <div className="flex flex-wrap items-center gap-2 text-caption text-subtle" data-frp-aliyun-picker="login">
        {t('在「账号授权」里登录阿里云后，可以直接从账号里选服务器')}
        <Button variant="link" className="text-caption" onClick={() => openSettings('integrations')}>
          <ShieldCheck className="h-3.5 w-3.5" />
          {t('去登录阿里云')}
        </Button>
      </div>
    )

  const pick = (s: AliyunServer) =>
    patch((c) => ({
      ...c,
      host: s.ip,
      aliyun: { ...c.aliyun, regionId: s.regionId, instanceId: s.id, kind: s.kind, securityGroupId: '' },
    }))
  const items = list?.items ?? []
  const current = items.find((s) => s.ip === draft.host)
  return (
    <div className="flex flex-col gap-1.5" data-frp-aliyun-picker="list">
      <div className="flex items-center gap-2">
        <Select
          className="min-w-0 flex-1"
          aria-label={t('从阿里云账号里选服务器')}
          placeholder={
            loading
              ? t('正在列出阿里云账号下的服务器…')
              : items.length
                ? t('从阿里云账号里选服务器')
                : t('账号下没有带公网 IP 的服务器')
          }
          value={current ? `${current.kind}:${current.id}` : ''}
          disabled={loading || !items.length}
          onChange={(e) => {
            const s = items.find((x) => `${x.kind}:${x.id}` === e.target.value)
            if (s) pick(s)
          }}
          options={items.map((s) => ({
            value: `${s.kind}:${s.id}`,
            group: KIND[s.kind](),
            label: `${s.name || s.id} · ${s.ip} · ${s.regionId}${s.status && s.status !== 'Running' ? ` · ${s.status}` : ''}`,
          }))}
        />
        {loading ? (
          <Spinner className="mx-2 text-run" />
        ) : (
          <IconButton icon={RefreshCw} size="sm" label={t('重新列出服务器')} onClick={() => load(true)} />
        )}
      </div>
      <span className="text-caption text-subtle">
        {list?.via === 'accessKey'
          ? t('用下面填的 AccessKey 查的')
          : t('用「账号授权」里登录的阿里云 CLI 查的（{account}）', { account: data.aliyunCli.account || t('已登录') })}
      </span>
      {error && <span className="text-caption whitespace-pre-line text-danger">{error}</span>}
      {list?.notes.map((n) => (
        <span key={n} className="text-caption text-warning">
          {n}
        </span>
      ))}
    </div>
  )
}
