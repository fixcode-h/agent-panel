import { useState } from 'react'
import { Copy, ShieldCheck } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { rulesText, securityRules } from '@shared/tools/frp/config'
import type { AliyunApplyResult } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { copyText } from '@/lib/copy-text'
import { useNav } from '@/lib/data'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FoldBar } from '@/components/ui/fold-bar'
import { Field, Input } from '@/components/ui/input'
import type { FrpPage } from './use-frp'

/**
 * 阿里云安全组（轻量应用服务器是防火墙）：在「账号授权」里登录了阿里云 CLI，或填了 AccessKey，
 * 部署 / 同步时就自动放行（用户 2026-12-11）；都没有也行，下面的规则照着去控制台点。
 * CLI 登录着就只用 CLI，不显示 AccessKey（用户 2026-12-22：「CLI 登录了没必要用」）；没登录时
 * AccessKey 收在折叠条里当备用。Secret 加密存本机，网页只看到末 4 位
 */
export function FrpAliyunCard({ page }: { page: FrpPage }) {
  const { data, draft, patch, busy, run, aliyunSecret, setAliyunSecret } = page
  const [result, setResult] = useState<AliyunApplyResult | null>(null)
  const { openSettings } = useNav()
  const [akOpen, setAkOpen] = useState<boolean | null>(null)
  if (!data || !draft || draft.provider !== 'aliyun') return null
  const rules = securityRules(draft)
  const ali = data.config.aliyun
  const hasSecret = !!data.secrets.aliyunSecretTail
  const cli = data.aliyunCli.authed
  const ready = (cli || (!!draft.aliyun.accessKeyId && (hasSecret || !!aliyunSecret.trim()))) && !!draft.host
  const swas = draft.aliyun.kind === 'swas'
  // 备用的 AccessKey：填过就默认展开，没填过收着
  const showAk = akOpen ?? (!!draft.aliyun.accessKeyId || hasSecret)

  return (
    <Card padding="lg" className="flex flex-col gap-5" data-frp-aliyun>
      <div className="flex flex-col gap-1">
        <h3 className="text-heading font-semibold">{swas ? t('阿里云防火墙') : t('阿里云安全组')}</h3>
        <span className="text-caption text-subtle">
          {cli
            ? t('已在「账号授权」里登录阿里云（{account}）：部署和同步时自动放行下面的端口', {
                account: data.aliyunCli.account || t('已登录'),
              })
            : t('部署和同步时可以自动按公网 IP 找到实例并放行下面的端口；不配也行，照着规则去控制台手动加')}
        </span>
      </div>
      {!cli && (
        <div className="flex flex-col gap-3" data-frp-aliyun-auth>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => openSettings('integrations')}>
              <ShieldCheck className="h-3.5 w-3.5" />
              {t('去账号授权登录阿里云')}
            </Button>
            <span className="text-caption text-subtle">{t('推荐：登录一次，选服务器和放行都不用再填 AccessKey')}</span>
          </div>
          <FoldBar open={showAk} onToggle={() => setAkOpen(!showAk)} data-frp-aliyun-ak>
            {t('或者填 AccessKey（RAM 子账号）')}
          </FoldBar>
          {showAk && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('AccessKey ID')}>
                <Input
                  value={draft.aliyun.accessKeyId}
                  onChange={(e) =>
                    patch((c) => ({ ...c, aliyun: { ...c.aliyun, accessKeyId: e.target.value.trim() } }))
                  }
                  className="font-mono"
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              <Field
                label={t('AccessKey Secret')}
                tip={t('建议用只有 ECS 安全组权限的 RAM 子账号。Secret 加密存在本机，不进备份、不回到网页')}
              >
                <div className="flex items-center gap-2">
                  <Input
                    type="password"
                    autoComplete="off"
                    aria-label={t('AccessKey Secret')}
                    value={aliyunSecret}
                    placeholder={
                      hasSecret
                        ? t('已设置（末 4 位 {tail}），输入新的替换', { tail: data.secrets.aliyunSecretTail })
                        : t('未设置')
                    }
                    onChange={(e) => setAliyunSecret(e.target.value)}
                    className="min-w-0 flex-1 font-mono"
                  />
                  {hasSecret && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!!busy}
                      onClick={() => void run('clear-ali', () => page.save({ clearAliyunSecret: true }), false)}
                    >
                      {t('清除')}
                    </Button>
                  )}
                </div>
              </Field>
            </div>
          )}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('远程桌面的访问来源')} hint={t('0.0.0.0/0 是任何地址；知道对方的公网 IP 就填 IP/32，更安全')}>
          <Input
            value={draft.sourceCidr}
            onChange={(e) => patch((c) => ({ ...c, sourceCidr: e.target.value.trim() }))}
            className="font-mono"
            spellCheck={false}
          />
        </Field>
        {ali.instanceId && (
          <div className="flex flex-col justify-center gap-0.5 text-caption text-subtle">
            <span>{t('实例 {id}（{region}）', { id: ali.instanceId, region: ali.regionId })}</span>
            <span>
              {ali.kind === 'swas'
                ? t('轻量应用服务器，放行写进它的防火墙')
                : t('安全组 {id}', { id: ali.securityGroupId })}
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t pt-4">
        <span className="text-body font-medium">{t('要放行的入方向规则')}</span>
        <table className="w-full text-body">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="py-1 pr-3 font-normal">{t('协议')}</th>
              <th className="py-1 pr-3 font-normal">{t('端口')}</th>
              <th className="py-1 pr-3 font-normal">{t('授权对象')}</th>
              <th className="py-1 font-normal">{t('用途')}</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={`${r.protocol}${r.portRange}`}>
                <td className="py-1 pr-3">{r.protocol.toUpperCase()}</td>
                <td className="py-1 pr-3 font-mono">{r.ports}</td>
                <td className="py-1 pr-3 font-mono">{r.cidr}</td>
                <td className="py-1 text-muted">{r.purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {result && (
          <p className="text-caption text-success" data-frp-aliyun-result>
            {t('已放行：新加 {added} 条，原来就有 {existed} 条', {
              added: String(result.added.length),
              existed: String(result.existed.length),
            })}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void copyText(rulesText(rules), { done: t('已复制'), fail: t('复制失败') })}
          >
            <Copy className="h-3.5 w-3.5" />
            {t('复制规则')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!ready || !!busy}
            title={ready ? undefined : t('先在账号授权里登录阿里云（或填 AccessKey），再填服务器公网 IP')}
            onClick={() =>
              void run('aliyun', () => call(C.frpAliyunApply, { body: {} })).then((r) => {
                if (r) setResult(r)
              })
            }
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('现在放行')}
          </Button>
        </div>
      </div>
    </Card>
  )
}
