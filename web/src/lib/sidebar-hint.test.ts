/**
 * 侧栏行收起时的提示要同时表达「名字 + 圆点提示 + 有新版本」：
 * 界面检查不好构造两个提示都在的场景（要真的有新版本），靠这里钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rowTip } from '@/lib/sidebar-hint'

test('收起时的提示：名字和两条提示都带上，空的不留分隔符', () => {
  assert.equal(rowTip('UE'), 'UE')
  assert.equal(rowTip('UE', '本次日志有错误'), 'UE · 本次日志有错误')
  assert.equal(rowTip('设置', undefined, '有新版本'), '设置 · 有新版本')
  // 两个来源同时存在时谁都不吃
  assert.equal(rowTip('UE', '本次日志有错误', '有新版本'), 'UE · 本次日志有错误 · 有新版本')
})
