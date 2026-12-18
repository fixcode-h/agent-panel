/**
 * 在浏览器里打开「正式版前端 + 真实服务端」：构建前端、起一个小静态服务器托管它并把 /api 原样转给服务、开 Chromium。
 * 端到端的浏览器分片（scripts/e2e/15-browser.mjs）和以后改跑真服务端的界面检查（重构设计 2026-12-18 第五期）共用这一份，
 * 不在每个分片里各起一遍。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.json': 'application/json',
}

/** 构建正式版前端到临时目录（不碰仓库里的 dist/），返回目录 */
export function buildFrontend(root) {
  const dist = mkdtempSync(path.join(tmpdir(), 'agent-panel-e2e-dist-'))
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'config/vite.config.ts', '--outDir', dist],
    { cwd: root, stdio: 'ignore' },
  )
  if (!existsSync(path.join(dist, 'index.html'))) throw new Error('前端没构建出来')
  return dist
}

/** 托管 dist，/api 和 /sandbox 原样转给 baseUrl 的服务（包括 SSE 长连接；不加转发头，算本机访问）。返回站点地址和关闭函数。
 * extra(req, res, url) 可以先接走个别路径 */
export async function serveSite(dist, baseUrl, extra) {
  const api = new URL(baseUrl)
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    // 调用方自己接的路径（界面检查读写预置数据的桥）：返回 true 表示接走了
    if (extra?.(req, res, url)) return
    // 和开发服务器的转发表一样（config/vite.config.ts）：接口和产出预览的沙盒页都归服务端
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/sandbox/')) {
      // Host 换成服务自己的，和浏览器直接打开服务时一样
      const up = http.request(
        {
          host: api.hostname,
          port: api.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: api.host },
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers)
          r.pipe(res)
        },
      )
      up.on('error', () => res.destroy())
      req.pipe(up)
      return
    }
    const p = decodeURIComponent(url.pathname)
    const f = path.join(dist, p === '/' ? 'index.html' : p)
    const file = f.startsWith(dist) && existsSync(f) && !f.endsWith(path.sep) ? f : path.join(dist, 'index.html')
    res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream')
    res.end(readFileSync(file))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { site: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

/**
 * 构建、托管、开浏览器，一步到位。errors 收页面报错和本站点的控制台错误，分片最后断言它是空的。
 * 用完调 close()
 */
export async function openRealSite(root, baseUrl, { viewport = { width: 1280, height: 860 } } = {}) {
  const served = await serveSite(buildFrontend(root), baseUrl)
  const exe = process.env.CHROMIUM_PATH
  const browser = await chromium.launch(exe ? { executablePath: exe } : {})
  const errors = []
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(`页面出错：${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error' && m.location().url.startsWith(served.site)) errors.push(`控制台错误：${m.text()}`)
  })
  return {
    site: served.site,
    page,
    errors,
    /** 对话页的地址 */
    taskUrl: (projectId, taskId) =>
      `${served.site}/#/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(taskId)}`,
    close: async () => {
      await browser.close()
      served.close()
    },
  }
}
