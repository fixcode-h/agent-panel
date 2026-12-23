import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'log-stream-'))
process.env.AGENT_PANEL_APP_DIR = dir
const { openLogStream } = await import('./log-stream.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('日志写不进去：不冒成没接住的异常，继续写不做事，end 的回调照样来', async () => {
  // 目录不存在，打开就失败
  const s = openLogStream(path.join(dir, 'nope', 'a.log'), '编译')
  s.write('第一行\n')
  await new Promise((r) => s.once('close', r))
  s.write('第二行\n')
  await new Promise<void>((r) => s.end(() => r()))
  assert.equal((s.errored as NodeJS.ErrnoException).code, 'ENOENT')
})
