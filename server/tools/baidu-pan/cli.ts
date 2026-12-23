/**
 * 「百度网盘下载」调百度官方命令行 bdpan：找到它、用户点了按钮才装、跑一条命令拿 JSON。
 *
 * 安装器从百度自己的 CDN 下，核对官方脚本里写的 SHA256 才运行，参数和官方 install.sh 一样（--yes）。
 * 登录凭据由 bdpan 自己加密存在 ~/.config/bdpan，面板不读那个文件，也不经手令牌。
 */
import { chmod, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import {
  BDPAN_MIN_VERSION,
  BDPAN_SKILL,
  bdpanInstaller,
  parseBdpanVersion,
  versionBelow,
} from '../../../shared/tools/baidu-pan/cli.ts'
import { PanCliError, readOutput } from '../../../shared/tools/baidu-pan/output.ts'
import type { PanCli } from '../../../shared/tools/baidu-pan/schema.ts'
import { findCommand } from '../../exec/find-command.ts'
import { capture, childEnv, runProcess } from '../../exec/process.ts'
import { startJob } from '../../jobs/registry.ts'
import { log } from '../../log.ts'
import { CACHE_DIR } from '../../store.ts'
import { fetchVerified } from '../../update/fetch-binary.ts'

/**
 * 官方安装器放的位置：类 Unix 在 ~/.local/bin，Windows 在 %LOCALAPPDATA%\bdpan。
 * 装完 PATH 只写进注册表，面板进程看不到（官方脚本在 Windows 上也因此误报失败，issue #62），所以按目录再找一遍
 */
const DIRS = [
  '%LOCALAPPDATA%\\bdpan',
  '%USERPROFILE%\\.local\\bdpan\\current',
  '~/.local/bin',
  '~/.local/bdpan/current',
]

// 模块状态：缓存，丢了重新找；安装后清掉
let found: { path: string; version: string } | null | undefined
// 模块状态：会话，正在跑的安装；重启面板就没了
let installing: PanCli['installing'] = null
// 模块状态：会话，上次安装失败的原因
let installError = ''

async function locate(fresh = false) {
  if (found !== undefined && !fresh) return found
  // AGENT_PANEL_BDPAN：测试用假命令行顶替（和 AGENT_PANEL_NPM 一个做法）
  const file =
    process.env.AGENT_PANEL_BDPAN ||
    (await findCommand('bdpan', { dirs: process.platform === 'win32' ? DIRS : DIRS.slice(2) }))?.path
  if (!file) return (found = null)
  const r = await capture(file, ['version', '--no-check-update'], homedir(), childEnv([]), 15_000)
  if (r.spawnError) return (found = null)
  found = { path: file, version: parseBdpanVersion(`${r.stdout}\n${r.stderr}`) }
  return found
}

/** 测试时换成本机的假安装器（AGENT_PANEL_BDPAN_INSTALLER = 「网址 校验值」），平时用官方那份固定的 */
function installerPkg() {
  const [url, sha256] = (process.env.AGENT_PANEL_BDPAN_INSTALLER ?? '').split(' ')
  if (url && sha256) return { name: path.basename(new URL(url).pathname), url, sha256 }
  return bdpanInstaller(process.platform, process.arch)
}

export async function cliState(fresh = false): Promise<PanCli> {
  const f = await locate(fresh)
  return {
    installed: !!f,
    version: f?.version ?? '',
    // 版本认不出时不拦：真的太旧，登录时它自己会回 upgrade_required
    tooOld: !!f?.version && versionBelow(f.version, BDPAN_MIN_VERSION),
    path: f?.path ?? '',
    supported: !!bdpanInstaller(process.platform, process.arch),
    installing,
    error: installError,
  }
}

/** 下载、核对、运行官方安装器；changed 在每次进度变化时调。同一时间只装一份 */
export async function installCli(changed: () => void) {
  if (installing) return
  const pkg = installerPkg()
  if (!pkg) throw new Error(t('百度没有出这个系统的安装器：{os} {arch}', { os: process.platform, arch: process.arch }))
  const ac = new AbortController()
  const job = startJob({
    source: 'panel',
    tool: 'baidu-pan',
    kind: 'install',
    title: t('安装百度网盘命令行'),
    cancel: () => ac.abort(),
  })
  const step = (name: string, percent: number) => {
    installing = { step: name, percent }
    job.progress({ phase: name, ...(percent >= 0 ? { done: percent, total: 100 } : {}) })
    changed()
  }
  installError = ''
  const file = path.join(CACHE_DIR, 'bdpan', pkg.name)
  try {
    step(t('正在下载安装器'), -1)
    await fetchVerified({ urls: [pkg.url], sha256: pkg.sha256 }, file, {
      onPercent: (n) => step(t('正在下载安装器'), n),
      onSource: (label) => job.log(label),
      signal: ac.signal,
    })
    if (process.platform !== 'win32') await chmod(file, 0o755)
    step(t('校验通过，正在运行安装器'), -1)
    const r = await runProcess({
      command: file,
      args: ['--yes'],
      cwd: path.dirname(file),
      env: childEnv([]),
      timeoutMs: 10 * 60_000,
      signal: ac.signal,
      onLine: (l) => job.log(l),
      onStderr: (s) => job.log(s),
    })
    if (r.killed) throw new Error(r.killed === 'stopped' ? t('已取消安装') : t('安装器 10 分钟没有跑完，已停掉'))
    // 只看装没装上，不看退出码：官方安装器在 Windows 上装好了也会因为 PATH 没刷新报失败
    const now = await locate(true)
    if (!now) throw new Error(t('安装器跑完了，但没找到 bdpan：{log}', { log: r.stderr.trim().slice(-300) || '—' }))
    if (now.version && versionBelow(now.version, BDPAN_MIN_VERSION))
      throw new Error(t('装好的 bdpan 是 {version}，需要 {min} 以上', { version: now.version, min: BDPAN_MIN_VERSION }))
    await rm(file, { force: true })
    job.end(true)
  } catch (e) {
    installError = ac.signal.aborted ? t('已取消安装') : (e as Error).message
    log.warn('baidu-pan', '安装 bdpan 失败', { error: installError })
    job.end(false, installError)
  } finally {
    installing = null
    changed()
  }
}

/** 每条命令都带上的参数：JSON 输出、不自动查更新、授权走「给网页地址」那种流程（不在命令行里等） */
const COMMON = [
  '--json',
  '--no-check-update',
  '--auth-flow',
  'cli',
  '--skill-name',
  BDPAN_SKILL.name,
  '--skill-version',
  BDPAN_SKILL.version,
]

export interface RunOpts {
  /** 不给就是 60 秒；下载传 0 不限时 */
  timeoutMs?: number
  signal?: AbortSignal
}

/** 跑一条命令拿原始输出（登录要自己看状态）；日志只记子命令，参数里有分享链接和提取码 */
export async function runBdpan(args: string[], o: RunOpts = {}) {
  const f = await locate()
  if (!f) throw new PanCliError('upgrade', t('还没装百度命令行 bdpan'))
  const lines: string[] = []
  const r = await runProcess({
    command: f.path,
    args: [...args, ...COMMON],
    cwd: homedir(),
    env: childEnv([]),
    timeoutMs: o.timeoutMs ?? 60_000,
    signal: o.signal,
    onLine: (l) => lines.push(l),
  })
  if (r.spawnError) {
    found = undefined
    throw new Error(t('bdpan 启动失败：{error}', { error: r.spawnError }))
  }
  if (r.killed === 'timeout') throw new PanCliError('timeout', t('连百度超时了，检查网络后再试'))
  if (r.killed) throw new Error(t('已取消'))
  return { stdout: lines.join('\n'), stderr: r.stderr }
}

/** 跑一条命令，拆掉信封返回数据；要授权、报错都抛 PanCliError */
export async function bdpan(args: string[], o: RunOpts = {}): Promise<unknown> {
  const r = await runBdpan(args, o)
  return readOutput(r.stdout, r.stderr)
}
