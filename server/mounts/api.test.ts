/**
 * 「外面能做什么」、开机自动启动只收面板页面发来的改动（server/http-guards.ts 的 fromPanelPage）：
 * 别的写接口没有 Origin 也收，这两个漏了的话外面的 Agent 一句 curl 就能把「先问我」改成「直接做」。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const data = mkdtempSync(path.join(tmpdir(), 'ap-mounts-api-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { mountsApi } = await import('./api.ts')

test('权限表和自启动：不是面板页面发来的一律 403', async () => {
  const api = mountsApi()
  // 请求体故意是空的：放过去的会因为缺字段回 400，不会真的改到什么
  const put = async (url: string, headers: Record<string, string>) => {
    const h = { 'content-type': 'application/json', host: '127.0.0.1:8787', ...headers }
    return (await api.request(url, { method: 'PUT', headers: h, body: '{}' })).status
  }
  for (const url of ['/perms', '/autostart']) {
    assert.equal(await put(url, {}), 403, '命令行里的 curl')
    assert.equal(await put(url, { origin: 'null' }), 403, '沙箱页面')
    assert.equal(await put(url, { origin: 'https://example.com' }), 403)
    assert.equal(await put(url, { origin: 'http://127.0.0.1:3000' }), 403, '本机的别的网页，浏览器没说是不是同源')
    const local = { origin: 'http://localhost:3000' }
    assert.equal(await put(url, { ...local, 'sec-fetch-site': 'same-site' }), 403, '本机的别的网页')
    assert.equal(await put(url, { origin: 'http://127.0.0.1:8787' }), 400, '面板自己的页面，浏览器不发 Sec-Fetch-Site')
    assert.equal(await put(url, { ...local, 'sec-fetch-site': 'same-origin' }), 400, '开发服务器转发来的，Host 对不上')
  }
})
