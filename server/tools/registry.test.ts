/** 小工具的登记表和契约、网页那边的登记表对得上：漏登记一项时接口 404，或者列表里有这个工具、点开全是报错 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { toolsContract } from '../../shared/api-contract/tools.ts'

const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-panel-tools-'))
process.env.AGENT_PANEL_DATA = dir
after(() => rmSync(dir, { recursive: true, force: true }))
const { SMALL_TOOLS } = await import('./registry.ts')

test('契约里的每个接口都由对应的小工具挂上，网页列表里的工具服务端都有', () => {
  const mounted = SMALL_TOOLS.map((x) => ({ base: `/tools/${x.id}`, routes: x.api().routes }))
  for (const { method, path: p } of Object.values(toolsContract)) {
    const tool = mounted.find((x) => p === x.base || p.startsWith(`${x.base}/`))
    assert.ok(
      tool?.routes.some((r) => r.method === method && r.path === p),
      `${method} ${p} 没有挂上`,
    )
  }
  const web = readFileSync(path.join(import.meta.dirname, '../../web/src/components/tools/registry.tsx'), 'utf8')
  const ids = [...web.matchAll(/^ {4}id: '([\w-]+)',$/gm)].map((m) => m[1])
  assert.deepEqual(ids.sort(), SMALL_TOOLS.map((x) => x.id).sort())
})
