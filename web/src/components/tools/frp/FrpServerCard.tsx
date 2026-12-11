import { useState } from 'react'
import { KeyRound, LogIn, Rocket, ShieldOff, UploadCloud, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpAuth, FrpLoginResult, FrpProvider } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { FrpAliyunPicker } from './FrpAliyunPicker'
import { FrpSteps } from './FrpSteps'
import { FrpSyncDiff } from './FrpSyncDiff'
import type { FrpPage } from './use-frp'

const AUTH_HINT: Record<FrpAuth, () => string> = {
  savedPassword: () => t('密码加密存在本机数据目录（不进备份、不回到网页），以后部署、同步不用再输'),
  panelKey: () => t('部署时在服务器装一把面板专用密钥，之后用密钥登录，不再保存密码'),
  askEveryTime: () => t('什么都不存，每次部署、同步、测试都输一次密码'),
}

const num = (s: string, fallback: number) => {
  const n = Number.parseInt(s, 10)
  return Number.isFinite(n) ? n : fallback
}

/** 云服务器：地址、SSH 登录方式、部署 / 同步和进度 */
export function FrpServerCard({ page }: { page: FrpPage }) {
  const { data, draft, patch, busy, run, password, setPassword } = page
  const [login, setLogin] = useState<FrpLoginResult | null>(null)
  // 测试登录的结果是当时的样子：部署完（部署时间变了）就收起，不再显示「还没装 frps」这种旧结论
  const deployedAt = data?.config.deployed.at
  const [loginAt, setLoginAt] = useState(deployedAt)
  if (loginAt !== deployedAt) {
    setLoginAt(deployedAt)
    setLogin(null)
  }
  const [preview, setPreview] = useState(false)
  if (!data || !draft) return null
  const cfg = data.config
  const job = data.job
  const running = !!job?.running
  const deployed = !!cfg.deployed.version
  const needPw =
    draft.auth === 'askEveryTime' ||
    (draft.auth === 'savedPassword' && !data.secrets.password) ||
    (draft.auth === 'panelKey' && !data.secrets.panelKey)
  const pwReady = !needPw || !!password
  const canSsh = !!draft.host && pwReady && !running && !busy
  const pwPlaceholder =
    draft.auth === 'savedPassword' && data.secrets.password
      ? t('已保存，输入新的替换')
      : draft.auth === 'panelKey' && data.secrets.panelKey
        ? t('已装面板密钥，不用输密码')
        : t('服务器 SSH 密码')

  const testLogin = () =>
    run('login', (pw) => call(C.frpTestLogin, { body: pw })).then((r) => {
      if (r) setLogin(r)
    })

  return (
    <Card padding="lg" className="flex flex-col gap-5" data-frp-server>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-heading font-semibold">{t('云服务器')}</h3>
        {deployed && (
          <span className="text-caption text-subtle">
            {t('已部署 frps {version}（{os} {arch}）', {
              version: cfg.deployed.version ?? '',
              os: cfg.deployed.os ?? '',
              arch: cfg.deployed.arch ?? '',
            })}
          </span>
        )}
        <Segmented<FrpProvider>
          className="ml-auto"
          size="sm"
          label={t('云服务器类型')}
          value={draft.provider}
          onChange={(v) => patch((c) => ({ ...c, provider: v }))}
          options={[
            { id: 'aliyun', label: t('阿里云') },
            { id: 'linux', label: t('其他 Linux 服务器') },
          ]}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
        <Field label={t('公网 IP 或域名')}>
          <Input
            value={draft.host}
            onChange={(e) => patch((c) => ({ ...c, host: e.target.value.trim() }))}
            placeholder="47.100.x.x"
            className="font-mono"
            spellCheck={false}
          />
        </Field>
        <Field label={t('SSH 端口')}>
          <Input
            inputMode="numeric"
            value={String(draft.sshPort)}
            onChange={(e) => patch((c) => ({ ...c, sshPort: num(e.target.value, c.sshPort) }))}
            className="font-mono"
          />
        </Field>
        <Field label={t('用户名')}>
          <Input
            value={draft.sshUser}
            onChange={(e) => patch((c) => ({ ...c, sshUser: e.target.value.trim() }))}
            className="font-mono"
            spellCheck={false}
          />
        </Field>
      </div>

      {draft.provider === 'aliyun' && <FrpAliyunPicker page={page} />}

      <div className="flex flex-col gap-2">
        <span className="text-xs text-muted">{t('以后怎么登录')}</span>
        <Segmented<FrpAuth>
          label={t('以后怎么登录')}
          value={draft.auth}
          onChange={(v) => patch((c) => ({ ...c, auth: v }))}
          options={[
            { id: 'savedPassword', label: t('记住密码') },
            { id: 'panelKey', label: t('换成面板密钥') },
            { id: 'askEveryTime', label: t('每次输入') },
          ]}
        />
        <span className="text-caption text-subtle">{AUTH_HINT[draft.auth]()}</span>
        <div className="flex items-center gap-2">
          <Input
            type="password"
            autoComplete="off"
            aria-label={t('服务器 SSH 密码')}
            value={password}
            placeholder={pwPlaceholder}
            onChange={(e) => setPassword(e.target.value)}
            className="min-w-0 flex-1 font-mono"
          />
          {draft.auth === 'savedPassword' && data.secrets.password && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy}
              onClick={() => void run('clear-pw', () => page.save({ clearPassword: true }), false)}
            >
              {t('清除已存密码')}
            </Button>
          )}
          {data.secrets.panelKey && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canSsh}
              title={t('从服务器的 authorized_keys 里删掉面板密钥，本机也删掉')}
              onClick={() => void run('revoke', (pw) => call(C.frpRevokeKey, { body: pw }).then(page.setData))}
            >
              <ShieldOff className="h-3.5 w-3.5" />
              {t('撤销面板密钥')}
            </Button>
          )}
        </div>
      </div>

      {cfg.hostKey && (
        <div className="flex min-w-0 items-center gap-2 text-caption text-subtle">
          <KeyRound className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate font-mono" title={cfg.hostKey}>
            {t('服务器指纹 {fp}', { fp: cfg.hostKey })}
          </span>
          <Button
            variant="link"
            tone="muted"
            className="shrink-0 text-caption"
            title={t('服务器重装过系统时用：忘掉旧指纹，下次登录记新的')}
            onClick={() => void run('forget', () => call(C.frpForgetHostKey, { body: {} }).then(page.setData), false)}
          >
            {t('信任新指纹')}
          </Button>
        </div>
      )}

      {login && (
        <p className="text-body text-success" data-frp-login>
          {t('登录成功：{os} {arch}，{who}，{frps}', {
            os: login.os,
            arch: login.arch,
            who: login.root ? t('root 用户') : t('普通用户（改配置要 sudo）'),
            frps: login.frps ? t('已装 frps {v}', { v: login.frps }) : t('还没装 frps'),
          })}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!canSsh} onClick={() => void testLogin()}>
          <LogIn className="h-4 w-4" />
          {t('测试登录')}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {deployed && (
            <Button variant="secondary" disabled={!canSsh} onClick={() => setPreview(true)}>
              <UploadCloud className="h-4 w-4" />
              {t('同步参数')}
            </Button>
          )}
          <Button
            disabled={!canSsh}
            onClick={() =>
              void run('deploy', (pw) => call(C.frpDeploy, { body: pw }).then(page.setData)).then(() =>
                setPreview(false),
              )
            }
          >
            <Rocket className="h-4 w-4" />
            {deployed ? t('重新部署') : t('部署到服务器')}
          </Button>
        </div>
      </div>
      {!pwReady && draft.host && <p className="text-caption text-warning">{t('要登录服务器，请先输入密码')}</p>}

      {preview && !running && <FrpSyncDiff page={page} onClose={() => setPreview(false)} />}

      {job && (
        <div className="flex flex-col gap-3 rounded-lg bg-sel/30 p-4" data-frp-job={job.kind}>
          <div className="flex items-center gap-2">
            <span className="text-body font-medium">
              {job.kind === 'deploy' ? t('部署') : job.kind === 'sync' ? t('同步参数') : t('下载程序包')}
            </span>
            {!job.running && (
              <span className={job.error ? 'text-caption text-danger' : 'text-caption text-success'}>
                {job.error ? t('没有完成') : t('完成')}
              </span>
            )}
            {!job.running && (
              <Button
                size="icon-sm"
                variant="ghost"
                className="ml-auto"
                aria-label={t('收起')}
                title={t('收起')}
                onClick={() =>
                  void call(C.frpClearJob, { body: {} })
                    .then(page.setData)
                    .catch((e) => toast.error((e as Error).message))
                }
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <FrpSteps steps={job.steps} />
          {job.error && <p className="text-body whitespace-pre-line text-danger">{job.error}</p>}
        </div>
      )}
    </Card>
  )
}
