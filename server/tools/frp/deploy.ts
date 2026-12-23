/**
 * 部署 / 同步 frps：登录服务器 → 本机备好对应架构的 frps → 上传 → 装成 systemd 服务、写配置 →
 * （面板密钥方式）装公钥 →（填了 AccessKey）放行阿里云安全组 → 起本机 frpc。
 * 部署和同步是同一条路：同步时服务器上版本一致就不再上传程序。
 */
import { randomBytes } from 'node:crypto'
import { t } from '../../../shared/i18n.ts'
import {
  FRP_VERSION,
  REMOTE_BIN,
  REMOTE_DIR,
  REMOTE_SERVICE,
  configError,
  frpsConfig,
  frpsDiff,
} from '../../../shared/tools/frp/config.ts'
import type { FrpConfig, FrpLoginResult, FrpsDiff } from '../../../shared/tools/frp/schema.ts'
import { abortable } from '../../exec/abortable.ts'
import { log } from '../../log.ts'
import { applyAliyunRules } from './aliyun.ts'
import { integrationState } from '../../integrations.ts'
import { frpcRunning, restartFrpc } from './frpc.ts'
import { refreshAfterJob } from './frps-status.ts'
import { ensureBinary } from './packages.ts'
import { INSTALL_MS, connectSsh, installPanelKey, resolveAuth, run, runAsRoot, upload, type SshConn } from './ssh.ts'
import { runJob, step } from './state.ts'
import { ensureToken, loadConfig, patchConfig, putSecret } from './store.ts'

/** 服务器上执行的安装脚本：装 frps、写配置、注册 systemd 服务、放行系统防火墙 */
export function deployScript(
  c: Pick<FrpConfig, 'bindPort' | 'portStart' | 'portEnd' | 'tls'>,
  token: string,
  uploaded: string,
) {
  const range = `${c.portStart}-${c.portEnd}`
  return [
    'set -e',
    'command -v systemctl >/dev/null 2>&1 || { echo "AGENT_PANEL_ERR no-systemd"; exit 3; }',
    uploaded ? `install -m 755 ${uploaded} ${REMOTE_BIN} && rm -f ${uploaded}` : `test -x ${REMOTE_BIN}`,
    `mkdir -p ${REMOTE_DIR}`,
    `cat > ${REMOTE_DIR}/frps.toml <<'AGENT_PANEL_EOF'`,
    frpsConfig(c, token).trimEnd(),
    'AGENT_PANEL_EOF',
    `chmod 600 ${REMOTE_DIR}/frps.toml`,
    `echo ${FRP_VERSION} > ${REMOTE_DIR}/version`,
    `${REMOTE_BIN} verify -c ${REMOTE_DIR}/frps.toml >/dev/null 2>&1 || { ${REMOTE_BIN} verify -c ${REMOTE_DIR}/frps.toml; echo "AGENT_PANEL_ERR bad-config"; exit 6; }`,
    `cat > /etc/systemd/system/${REMOTE_SERVICE}.service <<'AGENT_PANEL_EOF'`,
    '[Unit]',
    'Description=Agent Panel frps',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    `ExecStart=${REMOTE_BIN} -c ${REMOTE_DIR}/frps.toml`,
    'Restart=always',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    'AGENT_PANEL_EOF',
    // 端口被别的程序占着时 frps 起不来：先查清楚是谁，直接告诉用户。ss 里进程名最多 15 个字符
    `for p in ${c.bindPort}; do`,
    '  owner=$(ss -ltnpH "sport = :$p" 2>/dev/null | grep -o \'users:(("[^"]*"\' | head -1 | cut -d\'"\' -f2)',
    '  case "$owner" in ""|agent-panel-frp*) ;; *) echo "AGENT_PANEL_ERR port-busy $p $owner"; exit 5 ;; esac',
    'done',
    'systemctl daemon-reload',
    `systemctl enable ${REMOTE_SERVICE} >/dev/null 2>&1 || true`,
    `systemctl restart ${REMOTE_SERVICE}`,
    // 系统防火墙开着时放行；阿里云的安全组在控制台或 OpenAPI，脚本改不了
    'if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then',
    `  firewall-cmd --permanent --add-port=${c.bindPort}/tcp >/dev/null`,
    `  firewall-cmd --permanent --add-port=${range}/tcp >/dev/null`,
    `  firewall-cmd --permanent --add-port=${range}/udp >/dev/null`,
    '  firewall-cmd --reload >/dev/null',
    'fi',
    'if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then',
    `  ufw allow ${c.bindPort}/tcp >/dev/null`,
    `  ufw allow ${c.portStart}:${c.portEnd}/tcp >/dev/null`,
    `  ufw allow ${c.portStart}:${c.portEnd}/udp >/dev/null`,
    'fi',
    'sleep 1',
    `if ! systemctl is-active --quiet ${REMOTE_SERVICE}; then journalctl -u ${REMOTE_SERVICE} -n 20 --no-pager 2>/dev/null || true; echo "AGENT_PANEL_ERR not-active"; exit 4; fi`,
    'echo AGENT_PANEL_OK',
    '',
  ].join('\n')
}

/** 服务器的情况：系统、架构、有没有 systemd、装没装过 frps */
async function probe(conn: SshConn) {
  const r = await run(
    conn,
    `uname -sm; command -v systemctl >/dev/null 2>&1 && echo systemd || echo nosystemd; cat ${REMOTE_DIR}/version 2>/dev/null || echo -; (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || echo Linux`,
  )
  const [sm = '', sd = '', ver = '-', pretty = ''] = r.out.split('\n').map((x) => x.trim())
  const [sys = '', arch = ''] = sm.split(/\s+/)
  return {
    linux: sys.toLowerCase() === 'linux',
    arch,
    systemd: sd === 'systemd',
    frps: ver === '-' ? '' : ver,
    os: pretty || sys,
  }
}

/** 测试登录：只看看服务器的情况，不改任何东西 */
export async function testLogin(password?: string): Promise<FrpLoginResult> {
  const c = await loadConfig()
  const err = configError(c)
  if (err) throw new Error(err)
  const conn = await connectSsh(c, await resolveAuth(c, password))
  try {
    const p = await probe(conn)
    // 服务器上装着面板的 frps 而配置里没记（换过地址、在别的电脑上部署过）：记上，按钮显示「重新部署」
    if (p.frps && c.deployed.version !== p.frps)
      await patchConfig((x) => {
        x.deployed = { version: p.frps, arch: p.arch, os: p.os, at: x.deployed.at ?? Date.now() }
      })
    // 记住密码方式：登录成功的密码顺手存下，后面同步参数不用再输
    if (password && c.auth === 'savedPassword') await putSecret('sshPassword', password)
    return {
      os: p.os,
      arch: p.arch,
      systemd: p.systemd,
      root: conn.root,
      frps: p.frps,
      fingerprint: conn.fingerprint,
      newHostKey: conn.newHostKey,
    }
  } finally {
    conn.client.end()
  }
}

/** 读回服务器上的 frps.toml 和版本，和本机的比 */
async function readRemote(conn: SshConn) {
  const r = await runAsRoot(
    conn,
    `cat ${REMOTE_DIR}/frps.toml 2>/dev/null || true; echo; echo AGENT_PANEL_VER $(cat ${REMOTE_DIR}/version 2>/dev/null)`,
  )
  const i = r.out.lastIndexOf('AGENT_PANEL_VER')
  return { text: i >= 0 ? r.out.slice(0, i) : '', version: i >= 0 ? r.out.slice(i + 15).trim() : '' }
}

export async function syncPreview(password?: string): Promise<FrpsDiff> {
  const c = await loadConfig()
  const err = configError(c)
  if (err) throw new Error(err)
  const conn = await connectSsh(c, await resolveAuth(c, password))
  try {
    return frpsDiff(c, await ensureToken(), await readRemote(conn))
  } finally {
    conn.client.end()
  }
}

/**
 * 部署只管服务器（用户 2026-12-11：「部署只是部署服务器，客户端需要单独按钮」）；本机 frpc 由「远程桌面」卡片的按钮起。
 * 同步参数改了令牌、端口，本机 frpc 正在跑时要按新参数重连，没在跑的不替用户启动
 */
const STEPS = (kind: 'deploy' | 'sync') => [
  { id: 'connect', title: t('SSH 登录服务器') },
  { id: 'download', title: t('本机准备 frps {version}', { version: FRP_VERSION }) },
  { id: 'upload', title: t('上传到服务器') },
  { id: 'install', title: t('装成系统服务、写配置、放行系统防火墙') },
  { id: 'key', title: t('装面板密钥') },
  { id: 'aliyun', title: t('阿里云安全组放行') },
  ...(kind === 'sync' ? [{ id: 'frpc', title: t('按新参数重连本机 frpc') }] : []),
]

/**
 * 部署或同步。马上返回，进度推给页面。
 * 密码只在这次连接里用：记住密码方式下登录成功后才存进加密区
 */
export function deployOrSync(kind: 'deploy' | 'sync', password?: string) {
  runJob(kind, STEPS(kind), async (signal) => {
    await doDeploy(kind, password, signal)
    // 部署、同步完顺手查一遍服务器上 frps 的情况，状态卡片跟着更新；不算在作业里
    void refreshAfterJob(password)
  })
}

async function doDeploy(kind: 'deploy' | 'sync', password: string | undefined, signal: AbortSignal) {
  const c = await loadConfig()
  const err = configError(c)
  if (err) throw new Error(err)
  step('connect', { state: 'run' })
  const conn = await connectSsh(c, await resolveAuth(c, password), { signal })
  try {
    const p = await probe(conn)
    if (!p.linux) throw new Error(t('目前只支持 Linux 服务器（检测到 {sys}）', { sys: p.os || '?' }))
    if (!p.systemd) throw new Error(t('服务器上没有 systemd，暂不支持自动部署'))
    step('connect', { state: 'ok', detail: `${p.os} · ${p.arch}${conn.root ? '' : ' · sudo'}` })
    if (password && c.auth === 'savedPassword') await putSecret('sshPassword', password)

    const needUpload = kind === 'deploy' || p.frps !== FRP_VERSION
    let remoteTmp = ''
    if (needUpload) {
      step('download', { state: 'run', percent: -1 })
      const local = await ensureBinary('frps', 'linux', p.arch, {
        signal,
        onPercent: (n) => step('download', { percent: n }, false),
        onSource: (label) => step('download', { detail: label }),
      })
      step('download', { state: 'ok', percent: undefined })
      step('upload', { state: 'run' })
      remoteTmp = `/tmp/agent-panel-frps-${randomBytes(4).toString('hex')}`
      await upload(conn, local, remoteTmp)
      step('upload', { state: 'ok' })
    } else {
      step('download', { state: 'skip', detail: t('服务器上已经是 {version}', { version: FRP_VERSION }) })
      step('upload', { state: 'skip' })
    }

    step('install', { state: 'run' })
    const token = await ensureToken()
    const r = await runAsRoot(conn, deployScript(c, token, remoteTmp), { timeoutMs: INSTALL_MS }).catch((e: Error) => {
      if (!signal.aborted) throw e
      throw new Error(t('已取消。安装脚本已经交给服务器，可能还会跑完：过一会儿点刷新看看服务器上的状态'))
    })
    if (r.code !== 0 || !r.out.includes('AGENT_PANEL_OK')) {
      if (r.out.includes('no-systemd')) throw new Error(t('服务器上没有 systemd，暂不支持自动部署'))
      const busy = r.out.match(/AGENT_PANEL_ERR port-busy (\d+) (\S+)/)
      if (busy)
        throw new Error(
          t('服务器上的端口 {port} 已经被 {name} 占用：停掉它，或换一个 frpc 连接端口后再同步。', {
            port: busy[1],
            name: busy[2],
          }),
        )
      if (/incorrect password|sudo: .*password/i.test(r.out)) throw new Error(t('sudo 密码不对：请重新输入服务器密码'))
      throw new Error(
        t('在服务器上安装 frps 失败（退出码 {code}）：{log}', { code: String(r.code), log: r.out.trim() }),
      )
    }
    step('install', { state: 'ok' })

    if (c.auth === 'panelKey') {
      step('key', { state: 'run' })
      await installPanelKey(conn)
      // 换成面板密钥后密码不留
      await putSecret('sshPassword', '')
      step('key', { state: 'ok' })
    } else step('key', { state: 'skip', detail: t('没选面板密钥') })

    await patchConfig((x) => {
      x.deployed = { version: FRP_VERSION, arch: p.arch, os: p.os, at: Date.now() }
    })
  } finally {
    conn.client.end()
  }

  const fresh = await loadConfig()
  // 填了 AccessKey，或「账号授权」里登录了阿里云 CLI，就自动放行
  const aliyunReady =
    fresh.provider === 'aliyun' &&
    (!!fresh.aliyun.accessKeyId || !!(await abortable(signal, integrationState('aliyun')))?.authed)
  if (aliyunReady) {
    step('aliyun', { state: 'run' })
    const a = await abortable(signal, applyAliyunRules())
    step('aliyun', {
      state: 'ok',
      detail: a.added.length ? t('新加 {n} 条规则', { n: String(a.added.length) }) : t('规则已经都在'),
    })
  } else
    step('aliyun', {
      state: 'skip',
      detail: fresh.provider === 'aliyun' ? t('没填 AccessKey、也没在账号授权里登录阿里云：请在控制台手动放行') : '',
    })

  if (kind === 'sync') {
    if (frpcRunning()) {
      step('frpc', { state: 'run' })
      await abortable(signal, restartFrpc())
      step('frpc', { state: 'ok' })
    } else step('frpc', { state: 'skip', detail: t('本机 frpc 没在运行，点「远程桌面」里的按钮再启动') })
  }
  log.info('frp', kind === 'deploy' ? 'frps 已部署' : 'frps 参数已同步', { version: FRP_VERSION })
}
