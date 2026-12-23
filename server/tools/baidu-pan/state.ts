/**
 * 「百度网盘下载」给页面的整份状态：命令行装没装、登录着谁、下载任务。
 * 一变就整份推（PageSignal baidu-pan），页面不轮询；账号只在打开页面、登录和出错时查，不定时查。
 */
import { homedir } from 'node:os'
import { t } from '../../../shared/i18n.ts'
import { inNight } from '../../../shared/tools/baidu-pan/night.ts'
import { PanCliError, readLogin, readQuota, readWhoami } from '../../../shared/tools/baidu-pan/output.ts'
import type { PanAccount, PanOverview } from '../../../shared/tools/baidu-pan/schema.ts'
import { signalPages } from '../../page-events.ts'
import { defaultDownloadDir } from '../gh-download.ts'
import { bdpan, cliState, runBdpan } from './cli.ts'
import { configNotice, panState } from './store.ts'

const EMPTY: PanAccount = { state: 'checking', authUrl: '', name: '', vip: 'unknown', quota: null, message: '' }
// 模块状态：会话，最近一次查到的登录情况；重启后重查
let account: PanAccount = EMPTY
let checkedAt = 0 // 模块状态：会话，上次查账号的时间
/** 打开页面时离上次不到这么久就不重查 */
const FRESH_MS = 5 * 60_000

export const currentAccount = () => account
export function setAccount(patch: Partial<PanAccount>) {
  account = { ...account, ...patch }
  push()
}

export async function overview(freshCli = false): Promise<PanOverview> {
  const s = await panState()
  return {
    cli: await cliState(freshCli),
    account,
    jobs: [...s.jobs].sort((a, b) => b.createdAt - a.createdAt),
    settings: s.settings,
    configNotice: configNotice(),
    defaultDir: defaultDownloadDir() || homedir(),
    nightNow: inNight(new Date(), s.settings.night),
  }
}

let pushTimer: NodeJS.Timeout | undefined // 模块状态：会话，节流推送的定时器
/** 推给打开着的页面：状态变化马上推，下载进度按 500 毫秒合并 */
export function push(now = true) {
  const send = () => void overview().then((o) => signalPages({ type: 'baidu-pan', overview: o }))
  if (now) {
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = undefined
    send()
    return
  }
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    send()
  }, 500)
  pushTimer.unref?.()
}

/** 查登录着谁、什么会员、容量。查容量失败不影响登录状态 */
export async function checkAccount(force = false) {
  if (!force && Date.now() - checkedAt < FRESH_MS) return account
  checkedAt = Date.now()
  const cli = await cliState()
  if (!cli.installed) {
    setAccount({ ...EMPTY, state: 'out' })
    return account
  }
  try {
    const who = readWhoami(await bdpan(['whoami'], { timeoutMs: 30_000 }))
    // 等着用户在网页里点同意时，whoami 查到的仍是没登录，别把「等你授权」冲掉
    if (who.state === 'out' && account.state === 'pending') return account
    setAccount({ ...EMPTY, ...who })
    if (who.state === 'in') {
      const quota = await bdpan(['quota'], { timeoutMs: 30_000 })
        .then(readQuota)
        .catch(() => null)
      setAccount({ quota })
    }
  } catch (e) {
    if (e instanceof PanCliError && e.kind === 'auth') setAccount({ ...EMPTY, state: 'out', message: e.message })
    else setAccount({ ...EMPTY, state: 'error', message: (e as Error).message })
  }
  return account
}

/**
 * 登录：第一次调拿到授权网页的地址，用户在网页里点了同意以后再调一次就领到凭据（官方 login.sh 的流程，不等也不轮询）。
 * --auth-confirmed 表示用户已经看过安全须知，页面上要点了「授权登录」才会走到这里
 */
export async function login() {
  const again = account.state === 'pending'
  const r = await runBdpan(['login', '--auth-confirmed'])
  const got = readLogin(r.stdout, r.stderr)
  if (got.state === 'in') {
    account = EMPTY
    return checkAccount(true)
  }
  setAccount({
    ...EMPTY,
    ...got,
    message:
      got.state !== 'pending'
        ? got.message
        : again
          ? t('还没查到你的授权：先在网页里点「同意」，页面显示授权成功后再点一次')
          : '', // 第一次拿到网址：该怎么做页面上写着，命令行那句不用再显示一遍
  })
  return account
}

export async function logout() {
  await runBdpan(['logout'])
  account = EMPTY
  // 退没退成看它自己怎么说，不当成一定成功
  return checkAccount(true)
}
