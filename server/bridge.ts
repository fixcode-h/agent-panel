import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { t } from '../shared/i18n.ts'
import { appDir } from './update/index.ts'
import { log } from './log.ts'
import { DATA_DIR } from './store.ts'

// 出包时由 esbuild 把 extension/ 里的文件（base64）写进来：从旧版本「版本更新」过来时，
// 旧的更新程序不知道要复制 extension 目录，包里的扩展会缺失，这时从这里写出来
declare const __EXTENSION_FILES__: Record<string, string> | undefined
const EMBEDDED = typeof __EXTENSION_FILES__ === 'object' ? __EXTENSION_FILES__ : undefined

/**
 * 面板自带的浏览器扩展（extension/ 目录）和面板之间的桥：扩展现在只做「允许嵌入」（面板的网页页签嵌不让嵌的网页），
 * 每隔一会儿来报到，面板据此显示连接状态、让它跟着面板升级重新加载。
 * 网页生图（Gemini、ChatGPT）2026-12-10 起全部在 GPT 生图插件里（用户定：生图只用一个插件）。
 */

const ONLINE_MS = 45_000
let lastSeen = 0 // 模块状态：会话，跟着进程或连接一起没
let extVersion = '' // 模块状态：会话，跟着进程或连接一起没
/** 用户在面板里点了「刷新扩展」：下次扩展报到时让它重新加载 */
let reloadAsked = false // 模块状态：会话，跟着进程或连接一起没
export function browserStatus() {
  const online = Date.now() - lastSeen < ONLINE_MS
  return {
    connected: online,
    version: extVersion,
    /** 扩展所在的目录，在浏览器的扩展页面「加载已解压的扩展程序」选它 */
    extensionDir: extensionDir(),
    /** 面板自带的扩展版本，和 version 不一样时提示在扩展页面刷新 */
    latestVersion: bundledExtensionVersion(),
    browsers: installedBrowsers(),
  }
}

const manifestVersion = (json: string) => {
  try {
    return String(JSON.parse(json).version ?? '')
  } catch {
    return ''
  }
}
/** 面板自带的扩展版本；浏览器里装的版本比它旧时提示刷新扩展 */
export function bundledExtensionVersion() {
  if (EMBEDDED?.['manifest.json']) return manifestVersion(Buffer.from(EMBEDDED['manifest.json'], 'base64').toString())
  const f = path.join(appDir(), 'extension', 'manifest.json')
  return existsSync(f) ? manifestVersion(readFileSync(f, 'utf8')) : ''
}

/**
 * 扩展所在的目录。包里带的文件缺失或版本不对时，用打进 server.mjs 的文件重新写出来：
 * 优先写到程序目录，写不进去（装在只读位置）就写到数据目录
 */
/**
 * 扩展和面板之间的配对令牌。以前 /bridge 只看请求的 Origin 是不是 chrome-extension://，
 * Origin 谁都能伪造，本机其它扩展也能冒充。
 * 令牌存在数据目录里（只给本人读写），面板每次写出扩展文件时一起写进扩展目录的 pairing.json：
 * 只有从这个目录加载的扩展读得到，别的扩展读不到其它扩展的文件
 */
const TOKEN_FILE = path.join(DATA_DIR, 'bridge-token')
let token = '' // 模块状态：配置副本，重启时重读
export function bridgeToken() {
  if (token) return token
  try {
    token = readFileSync(TOKEN_FILE, 'utf8').trim()
  } catch {
    // 文件不存在或读不了：按没有处理
  }
  if (!token) {
    token = randomUUID()
    try {
      mkdirSync(DATA_DIR, { recursive: true })
      writeFileSync(TOKEN_FILE, token, { mode: 0o600 })
    } catch (e) {
      log.warn('bridge', '写配对令牌失败，这次运行期间有效', { error: (e as Error).message })
    }
  }
  return token
}
export const PAIRING_HEADER = 'x-panel-bridge'
/** 请求带的配对令牌对不对 */
export const bridgePaired = (header: string | undefined) => !!header && header === bridgeToken()

function writePairing(dir: string) {
  if (!dir) return dir
  const f = path.join(dir, 'pairing.json')
  const body = JSON.stringify({ token: bridgeToken() })
  try {
    if (!existsSync(f) || readFileSync(f, 'utf8') !== body) writeFileSync(f, body, { mode: 0o600 })
  } catch (e) {
    log.warn('bridge', '写扩展配对文件失败：扩展会连不上面板', { dir, error: (e as Error).message })
  }
  return dir
}

export function extensionDir() {
  return writePairing(findExtensionDir())
}

function findExtensionDir() {
  const dir = path.join(appDir(), 'extension')
  if (!EMBEDDED) return existsSync(dir) ? dir : ''
  const want = bundledExtensionVersion()
  for (const d of [dir, path.join(DATA_DIR, 'extension')]) {
    const f = path.join(d, 'manifest.json')
    if (existsSync(f) && manifestVersion(readFileSync(f, 'utf8')) === want) return d
    try {
      mkdirSync(d, { recursive: true })
      for (const [name, b64] of Object.entries(EMBEDDED)) writeFileSync(path.join(d, name), Buffer.from(b64, 'base64'))
      return d
    } catch (e) {
      log.warn('bridge', '写出浏览器扩展失败', { dir: d, error: (e as Error).message })
    }
  }
  return ''
}

type BrowserId = 'chrome' | 'edge'
const BROWSERS: { id: BrowserId; name: string; page: string; win: string[]; mac: string; linux: string[] }[] = [
  {
    id: 'chrome',
    name: 'Chrome',
    page: 'chrome://extensions/',
    win: ['Google\\Chrome\\Application\\chrome.exe'],
    mac: '/Applications/Google Chrome.app',
    linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'],
  },
  {
    id: 'edge',
    name: 'Edge',
    page: 'edge://extensions/',
    win: ['Microsoft\\Edge\\Application\\msedge.exe'],
    mac: '/Applications/Microsoft Edge.app',
    linux: ['microsoft-edge', 'microsoft-edge-stable'],
  },
]

/** 找浏览器的可执行文件；找不到返回空 */
function browserExe(b: (typeof BROWSERS)[number]) {
  if (process.platform === 'win32') {
    const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
    for (const base of bases)
      for (const rel of b.win) if (existsSync(path.join(base!, rel))) return path.join(base!, rel)
    return ''
  }
  if (process.platform === 'darwin') return existsSync(b.mac) ? b.mac : ''
  for (const dir of (process.env.PATH ?? '').split(':'))
    for (const name of b.linux) if (dir && existsSync(path.join(dir, name))) return path.join(dir, name)
  return ''
}

/** 本机装了的 Chrome / Edge */
export const installedBrowsers = () => BROWSERS.filter((b) => browserExe(b)).map((b) => ({ id: b.id, name: b.name }))

/**
 * 安装扩展：网页打不开 chrome://extensions，也不能替用户装未上架的扩展，
 * 所以由服务端用浏览器打开扩展页面（已经开着的浏览器会新开一个标签页），用户再点「加载已解压的扩展程序」
 */
export function openExtensionsPage(id: string) {
  const b = BROWSERS.find((x) => x.id === id)
  const exe = b && browserExe(b)
  if (!b || !exe) throw new Error(t('没有找到这个浏览器'))
  const [cmd, args] = process.platform === 'darwin' ? ['open', ['-a', exe, b.page]] : [exe, [b.page]]
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true })
  child.on('error', (e) => log.warn('bridge', '打开扩展页面失败', { error: e.message }))
  child.unref()
}

/** 让扩展重新加载（1.3 起的扩展支持）。扩展每隔几秒报到一次，报到时带上这个要求 */
export function askExtensionReload() {
  reloadAsked = true
}

export function bridgeApi() {
  return (
    new Hono()
      // 扩展每隔一会儿来报到
      .post('/hello', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { version?: string }
        lastSeen = Date.now()
        extVersion = String(body.version ?? '')
        // 告诉扩展面板自带的版本：浏览器不会自己重新加载已解压的扩展，1.3 起的扩展看到更新的版本会自己重新加载。
        // 先调 extensionDir()，确保磁盘上的扩展文件已经是这个版本
        extensionDir()
        const reload = reloadAsked
        reloadAsked = false
        return c.json({ ok: true, latestVersion: bundledExtensionVersion(), reload })
      })
  )
}
