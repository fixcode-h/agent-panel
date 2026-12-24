import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLIS, getCli } from '../clis.ts'
import { allowsOutside, outsideLabel, outsideWrites } from './outside.ts'

const kinds = (id: string) => Object.fromEntries(outsideWrites(getCli(id)!).map((w) => [w.what, w.when]))

test('面板还会在面板外写什么，从 CLI 定义算出来：每次执行都写的只剩 Command Code 的项目 MCP 配置', () => {
  // 这张表就是 ADR 0104 的「例外清单」：谁加了新的外写，这里要跟着改，评审时一眼看得到
  assert.deepEqual(kinds('claude'), {
    'api-config': 'cleanup',
    account: 'login',
    'mcp-store': 'cleanup',
    'skill-install': 'user',
    library: 'user',
    mount: 'user',
    'global-doc': 'cleanup',
  })
  assert.deepEqual(kinds('codex'), {
    'api-config': 'cleanup',
    account: 'login',
    'mcp-store': 'cleanup',
    'skill-install': 'user',
    library: 'user',
    mount: 'user',
    'global-doc': 'cleanup',
    'hook-trust': 'cleanup',
  })
  // Pi 的自定义 API 和 MCP 库都经扩展在启动时带（四期）：这两样只剩升级时清旧版本写的那份
  assert.deepEqual(kinds('pi'), {
    'api-config': 'cleanup',
    account: 'login',
    'mcp-store': 'cleanup',
    'cli-settings': 'user',
    'cli-packages': 'user',
    'skill-install': 'user',
    library: 'user',
    'global-doc': 'user',
  })
  assert.deepEqual(kinds('commandcode'), {
    'project-mcp': 'run',
    'api-config': 'api',
    account: 'login',
    'mcp-store': 'user',
    'skill-install': 'user',
    library: 'user',
    'global-doc': 'user',
  })
  const everyRun = CLIS.flatMap((d) =>
    outsideWrites(d)
      .filter((w) => w.when === 'run')
      .map((w) => `${d.id}:${w.what}`),
  )
  assert.deepEqual(everyRun, ['commandcode:project-mcp'])
})

test('每一种都有给用户看的说明，文件写的是定义里的路径', () => {
  for (const d of CLIS)
    for (const w of outsideWrites(d)) {
      const l = outsideLabel(w)
      assert.ok(l.title && l.desc, `${d.id}:${w.what} 要有说明`)
      assert.ok(w.files.length)
    }
  assert.ok(
    outsideWrites(getCli('commandcode')!)
      .find((w) => w.what === 'project-mcp')!
      .files.includes('.mcp.json'),
  )
  assert.ok(allowsOutside(getCli('pi')!, 'cli-settings'))
  assert.ok(!allowsOutside(getCli('claude')!, 'cli-settings'))
})
