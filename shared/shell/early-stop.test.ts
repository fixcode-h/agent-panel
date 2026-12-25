import assert from 'node:assert/strict'
import test from 'node:test'
import { stoppedEarly } from './early-stop.ts'

test('PowerShell 取够前几行就停掉前面的程序，退出码 255 不算失败', () => {
  const out = 'Exit code 255\nG:\\p\\a.lua\nG:\\p\\b.lua'
  assert.equal(stoppedEarly('rg --files "G:\\p" -g "*Chest*" | Select-Object -First 40', out), true)
  assert.equal(stoppedEarly('cd G:\\p; rg --files | Where-Object { $_ -match "x" } | select -first 5', out), true)
  // 一行输出都没有、退出码是别的：照样算失败
  assert.equal(stoppedEarly('rg --files "G:\\p" | Select-Object -First 40', 'Exit code 255'), false)
  assert.equal(stoppedEarly('rg "a(" "G:\\p" | Select-Object -First 40', 'Exit code 2\nregex parse error'), false)
  // 不是取前几行收着的、后面还跟着别的命令的，255 是那条命令自己的
  assert.equal(stoppedEarly('node build.js', out), false)
  assert.equal(stoppedEarly('node build.js | Select-Object -Last 5', out), false)
  assert.equal(stoppedEarly('rg --files | Select-Object -First 5; node build.js', out), false)
})
