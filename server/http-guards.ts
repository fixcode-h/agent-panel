import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { t } from '../shared/i18n.ts'
import { originAllowed } from './hosts.ts'
import { SANDBOX_CSP, SANDBOX_PREFIX } from './web-view/sandbox.ts'

/** 本地安装包上传：请求体就是安装包本身，不是 JSON */
const LOCAL_PACKAGE = '/api/app/local-package'
/** 插件 zip 上传（ADR 0059）：请求体也是文件本身 */
const PLUGIN_ZIP = '/api/plugins/install/zip'

/**
 * 写操作一般必须是 JSON（防跨站的简单请求，见 index.ts）。安装包、插件包上传例外，用 application/octet-stream：
 * 它不在 CORS 允许的简单请求类型里，跨站发送一样要先预检，面板不回允许头，照样发不过来
 */
export const rawUploadAllowed = (p: string, type = '') =>
  (p === LOCAL_PACKAGE || p === PLUGIN_ZIP) && /^application\/octet-stream\b/i.test(type)

/**
 * 是不是面板页面自己发来的。给「只能由用户在页面上改」的接口用（外面能做什么、开机自动启动）：
 * 面板的访问令牌默认关着、没有 Origin 的请求照收，不查这一条，外面的 Agent 一句最普通的 curl 就能把「先问我」改成「直接做」。
 * 防的是误操作：存心伪造请求头的拦不住，它和用户是同一个系统账号
 */
export function fromPanelPage(c: Context): boolean {
  const origin = c.req.header('origin')
  if (!origin || !originAllowed(origin)) return false
  // 浏览器说了是不是同源就听它的：开发时页面在 Vite 的端口上，Host 被转发改过，和 Origin 对不上
  const site = c.req.header('sec-fetch-site')
  return site ? site === 'same-origin' : new URL(origin).host === c.req.header('host')
}

/** 所有响应都要有的防护：防嵌套、请求体上限。从 index.ts 拆出来，那边只留路由装配 */
export function installHttpGuards(app: Hono) {
  // 不许被别的网页用 iframe 嵌进去：令牌默认关着时，任意网页都能嵌入面板诱导用户点「运行」「删除」（点击劫持）
  app.use('*', async (c, next) => {
    await next()
    // 沙箱源（网页页签里的本机 HTML）要能被面板自己嵌：只许同源的面板页面嵌，页面本身关进 CSP sandbox
    if (c.req.path.startsWith(SANDBOX_PREFIX)) {
      c.header('Content-Security-Policy', SANDBOX_CSP)
      c.header('X-Content-Type-Options', 'nosniff')
      return
    }
    c.header('X-Frame-Options', 'DENY')
    c.header('Content-Security-Policy', "frame-ancestors 'none'")
    c.header('X-Content-Type-Options', 'nosniff')
  })
  // 请求体上限：以前整段读进内存再检查，超大的请求能把面板内存吃光。
  // 附件上传 base64 后最大约 67MB；数据备份、对话导入可能很大，单独放宽；扩展和 MCP 只传图片和短文本
  const MB = 1024 * 1024
  const limitFor = (p: string) =>
    p === '/api/data/import' || p === '/api/tasks/import'
      ? 2048 * MB
      : p === LOCAL_PACKAGE
        ? 1024 * MB
        : p.startsWith('/api/bridge/')
          ? 40 * MB
          : p.startsWith('/api/mcp/')
            ? 16 * MB
            : 100 * MB
  app.use('/api/*', (c, next) =>
    bodyLimit({
      maxSize: limitFor(c.req.path),
      onError: (cc) =>
        cc.json({ error: t('请求太大，超过了 {mb} MB', { mb: Math.round(limitFor(cc.req.path) / MB) }) }, 413),
    })(c, next),
  )
}
