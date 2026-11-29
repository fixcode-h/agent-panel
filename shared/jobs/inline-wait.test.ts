import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inlineJobInfo, inlineWaitIds } from './inline-wait.ts'
import { bgPendingIds } from '../panel-tools.ts'

const BUILD =
  '已申请编译（编译 GameEditor），编号 b8bf05b3。编译目录空闲，马上开始。结果会推回给你；等的时候接着处理别的消息，不要另外跑编译。\n计划步骤「编译」已标成等待中，结果回来会推给你；现在接着做计划的下一步，不要干等。'

test('在工具里等到了：只留交出去那一句，接上结果段，那一行不再转圈', () => {
  assert.deepEqual(inlineWaitIds(BUILD), ['b8bf05b3'])
  const s = inlineJobInfo(BUILD, [{ id: 'b8bf05b3', text: '后台命令「UE 编译」跑完了：成功' }])
  assert.match(s, /^已申请编译（编译 GameEditor），编号 b8bf05b3。面板在工具里等到了结果/)
  assert.match(s, /【后台命令 b8bf05b3 已结束】后台命令「UE 编译」跑完了：成功/)
  assert.doesNotMatch(s, /不要干等|结果会推回给你/)
  assert.deepEqual(bgPendingIds(s), [])
})

test('run_background：没等到原样返回；等到了只留编号那句', () => {
  const info = '已放到后台（编号 0123abcd）。面板盯着它直到真正结束，结果都会推回给你：先去做不依赖它的事。'
  assert.equal(inlineJobInfo(info, []), info)
  const s = inlineJobInfo(info, [{ id: '0123abcd', text: '跑完了：失败' }])
  assert.match(s, /^已放到后台（编号 0123abcd）。面板在工具里等到了结果/)
  assert.doesNotMatch(s, /先去做不依赖它的事/)
})

test('几条编译只等到一部分：原说明留着，等到的接在后面，没等到的那条照旧转圈', () => {
  const info = '已申请编译（A、B），编号 aaaaaaaa、bbbbbbbb。结果会推回给你。'
  const s = inlineJobInfo(info, [{ id: 'aaaaaaaa', text: '成功' }])
  assert.match(s, /结果会推回给你/)
  assert.deepEqual(bgPendingIds(s), ['bbbbbbbb'])
})
