// 收尾前查 [排查-…] 临时代码（碰杯复盘 A7）：普通对话也查，列出文件和行号，文档不算
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { tempLeftovers } from './temp-leftovers.ts'

test('收尾前列出残留的临时代码，文档里提到前缀的不算', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'temp-left-'))
  await writeFile(path.join(dir, 'a.lua'), "local x = 1\nprint('[排查-碰杯] L1', x)\nreturn x\n")
  await writeFile(path.join(dir, 'b.md'), '临时日志用 [排查-主题] 前缀\n')
  await writeFile(path.join(dir, 'c.lua'), 'return 2\n')
  assert.deepEqual(await tempLeftovers(dir, ['a.lua', 'b.md', 'c.lua', 'gone.lua']), [
    "a.lua:2  print('[排查-碰杯] L1', x)",
  ])
})
