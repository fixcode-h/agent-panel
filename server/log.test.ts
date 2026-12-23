import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'panel-log-'))
process.env.AGENT_PANEL_APP_DIR = dir
const { log, logDir, logFile } = await import('./log.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('日志写不进去时不影响程序，歇一分钟再试：磁盘腾出来以后接着记', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  log.info('test', '开头')
  const file = logFile()
  // 目录换成同名文件：写不进去
  rmSync(logDir(), { recursive: true })
  writeFileSync(logDir(), '')
  log.info('test', '写不进去')
  rmSync(logDir())
  mkdirSync(logDir())
  t.mock.timers.tick(30_000)
  log.info('test', '还在歇')
  t.mock.timers.tick(31_000)
  log.info('test', '又能写了')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /还在歇/)
  assert.match(readFileSync(file, 'utf8'), /又能写了/)
})
