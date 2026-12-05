import assert from 'node:assert/strict'
import test from 'node:test'
import { structureFacts, structurePart } from './structure.ts'

const diff = [
  'diff --git a/Script/Sys.lua b/Script/Sys.lua',
  '--- a/Script/Sys.lua',
  '+++ b/Script/Sys.lua',
  '@@ -1,3 +1,12 @@',
  ' function Sys:Start()',
  '-    self.bOld = false',
  '+    self.bOld = true',
  '+    self.bHandoffSent = false',
  '+function Sys:PlayCamera()',
  '+function Sys:StopCamera()',
  '+function Sys:FadeOut()',
  '+function Sys:Start()',
  'diff --git a/Script/New.lua b/Script/New.lua',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/Script/New.lua',
  '@@ -0,0 +1,2 @@',
  '+function New:Run()',
  '+    self.bX = true',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '+function NotCode()',
].join('\n')

test('结构事实：新建文件单列；已有文件新加的函数和布尔去掉差异里原来就有的名字；不认的文件跳过', () => {
  const f = structureFacts(diff)
  assert.deepEqual(f.created, ['Script/New.lua'])
  assert.deepEqual(f.grown, [{ path: 'Script/Sys.lua', fns: ['PlayCamera', 'StopCamera', 'FadeOut'] }])
  assert.deepEqual(f.flags, [{ path: 'Script/Sys.lua', names: ['bHandoffSent'] }])
})

test('结构事实：评审提示词列出新函数和新标记，并说明文件长短不评；没有值得看的返回空', () => {
  const part = structurePart(diff)
  assert.match(part, /## 这次改动的结构/)
  assert.match(part, /往已有的 Script\/Sys\.lua 新加函数 3 个/)
  assert.match(part, /`bHandoffSent`/)
  assert.match(part, /文件长短不评/)
  assert.equal(structurePart(''), '')
  assert.equal(
    structurePart(
      diff
        .split('diff --git a/Script/New.lua')[0]
        .replace(/\+ {4}self\.bHandoffSent = false\n/, '')
        .replace(/\+function Sys:(Stop|Fade)\w+\(\)\n/g, ''),
    ),
    '',
  )
})
