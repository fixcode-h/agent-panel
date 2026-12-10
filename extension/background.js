// Agent 面板浏览器扩展的后台。
// 现在只做一件事：按站点允许面板的网页页签嵌入不让嵌入的网页（见文件末尾）。
// 网页生图 2026-12-10 起全部交给 GPT 生图插件和它自己的扩展（ChatGPT、Dot、Gemini 都在那边，用户定：生图只用一个插件）。
// 每隔一会儿向本机的 Agent 面板（http://127.0.0.1:<端口>/api/bridge）报到：面板据此显示「已连上」、并让扩展跟着面板升级自动重新加载。

const DEFAULT_PORT = 8787

let state = { connected: false, error: '' }
let reloadWanted = false

async function base() {
  const { port } = await chrome.storage.local.get('port')
  return `http://127.0.0.1:${port || DEFAULT_PORT}/api/bridge`
}

/**
 * 配对令牌：面板写出扩展文件时一起写进 pairing.json，每个请求都带上。
 * 面板不认没带令牌的请求（Origin 谁都能伪造）；读不到时每次重读，面板重新写出文件后就能连上
 */
let pairing = ''
async function pairToken() {
  if (pairing) return pairing
  try {
    const r = await fetch(chrome.runtime.getURL('pairing.json'))
    pairing = String((await r.json()).token ?? '')
  } catch {
    pairing = ''
  }
  return pairing
}
async function headers(extra = {}) {
  return { ...extra, 'X-Panel-Bridge': await pairToken() }
}

async function post(path, body) {
  const r = await fetch(`${await base()}/${path}`, {
    method: 'POST',
    headers: await headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  })
  if (r.status === 401) {
    // 令牌对不上（面板换了数据目录、扩展文件夹是旧的）：下次重读 pairing.json
    pairing = ''
    throw new Error('没有和面板配对：请在面板里点「刷新扩展」，或重新加载扩展')
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

async function hello() {
  try {
    const r = await post('hello', { version: chrome.runtime.getManifest().version })
    state.connected = true
    state.error = ''
    // 用户在面板里点了「刷新扩展」
    if (r?.reload) reloadWanted = true
    if (reloadWanted) chrome.runtime.reload()
    void selfUpdate(r?.latestVersion)
  } catch (e) {
    state.connected = false
    state.error = String(e?.message ?? e)
  }
  return state
}

const newer = (a, b) => {
  const x = String(a).split('.').map(Number)
  const y = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/**
 * 面板更新后扩展文件夹里已经是新版，但浏览器不会自己重新加载已解压的扩展，旧代码会一直跑下去：
 * 看到面板自带的版本更新就重新加载一次。每个版本只试一次，免得文件夹没更新时反复重载
 */
async function selfUpdate(latest) {
  if (!latest || !newer(latest, chrome.runtime.getManifest().version)) return
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor')
  if (reloadedFor === latest) return
  await chrome.storage.local.set({ reloadedFor: latest })
  chrome.runtime.reload()
}

// 报到：浏览器会让空闲的后台休眠，靠定时器每半分钟醒一次报一次
chrome.alarms.create('wake', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(() => void hello())
chrome.runtime.onStartup.addListener(() => void hello())
chrome.runtime.onInstalled.addListener(() => void hello())

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  // 弹出窗口要状态
  if (msg?.type === 'status') {
    void hello().then(reply)
    return true
  }
  return false
})

void hello()

// ---- 允许嵌入（面板的网页页签） ----
// 有的网站回 X-Frame-Options / CSP frame-ancestors，不许别的网页用 iframe 嵌入，面板的网页页签里就是一块空白。
// 用户在扩展弹窗里按站点打开「允许嵌入」后，只对「面板页面（127.0.0.1 / localhost）里嵌的这个站点的子框架」
// 去掉这两个响应头：用户自己在浏览器里直接打开这些网站时不受影响。默认一个站点都没有。
const EMBED_RULE_BASE = 9000

async function syncEmbedRules() {
  const { embedSites = [] } = await chrome.storage.local.get('embedSites')
  const old = await chrome.declarativeNetRequest.getDynamicRules()
  const removeRuleIds = old.filter((r) => r.id >= EMBED_RULE_BASE).map((r) => r.id)
  const addRules = embedSites.map((site, i) => ({
    id: EMBED_RULE_BASE + i,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
      ],
    },
    condition: {
      requestDomains: [site],
      resourceTypes: ['sub_frame'],
      initiatorDomains: ['127.0.0.1', 'localhost'],
    },
  }))
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules })
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.embedSites) void syncEmbedRules().catch(() => {})
})
chrome.runtime.onInstalled.addListener(() => void syncEmbedRules().catch(() => {}))
