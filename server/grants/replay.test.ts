/**
 * 命令回放：./replay-shapes.txt 里每条命令，面板的判断和期望一致。运行：npm run test:unit
 * 和 server/hooks/command-table.test.ts 的分工：那张表按「认不认得出」列边角写法，这里是 Agent 平时整条整条怎么写，
 * 看最后落到用户面前的是弹卡、退回还是什么都不问
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-replay-'))
const { commandShapes, replayCommand } = await import('./replay.ts')

const rows = readFileSync(new URL('./replay-shapes.txt', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => l.trim() && !l.startsWith('#'))

test('样本里每条命令：弹卡、退回、只读、放行和期望一致', () => {
  const got = rows.map((r) => {
    const command = r.replace(/^.*? \| /, '').replaceAll('⏎', '\n')
    // 带盘符的按 Windows 的路径规则算，其余按 Linux
    const win = /[A-Z]:[\\/]/i.test(command)
    const v = win
      ? replayCommand(command, 'G:\\ws\\Game', { home: 'C:\\Users\\u', path: path.win32 })
      : replayCommand(command, '/home/u/proj', { home: '/home/u', path: path.posix })
    return `${v.outcome} | ${command.replaceAll('\n', '⏎')}`
  })
  assert.deepEqual(got, rows)
})

test('命令的形状：只有程序、子命令和选项名，看不出路径、文件名和值', () => {
  assert.deepEqual(
    commandShapes('cd "G:/ws/Secret" && p4 set P4IGNORE=.p4ignore; p4 -c my_ws edit Secret.lua | head -5'),
    ['cd', 'p4 set P4IGNORE=', 'p4 edit -c', 'head'],
  )
  assert.deepEqual(commandShapes('for f in a b; do rm -rf "$f"; done'), ['rm -rf'])
  assert.deepEqual(commandShapes('python Secret_tool_with_a_long_name.py --secret-workspace-name-very-long x'), [
    'python 某个选项',
  ])
})
