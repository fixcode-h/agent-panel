/** 命令行里认「要改的文件」：p4 edit 的参数、带写动作时点名的资源文件。运行：npm run test:unit */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { p4Reshuffles, shellWrites } from './shell-write-targets.ts'

const dir = path.resolve('/w/proj')
/** 相对命令开始跑的目录写，好认 */
const rel = (list: string[]) => list.map((f) => path.relative(dir, f).split(path.sep).join('/'))
const own = (command: string) => rel(shellWrites(command, dir).own)
const writes = (command: string) => rel(shellWrites(command, dir).files)

test('p4 edit / open 的文件参数：跳过开关和开关的值、depot 路径和通配符；命令里换过目录的跟着算', () => {
  assert.deepEqual(own('cd Data && p4 -c ws edit -c 123 a.xlsx "b c.lua" //depot/x.lua ...'), [
    'Data/a.xlsx',
    'Data/b c.lua',
  ])
  assert.deepEqual(own('p4 opened a.xlsx'), [])
  assert.deepEqual(own('if (Test-Path a.lua) { p4.exe edit a.lua "$other" }'), ['a.lua'])
  assert.deepEqual(own('p4 edit icon%402x.png'), ['icon@2x.png'], 'p4 参数里转义过的换回磁盘上的名字')
  assert.ok(p4Reshuffles('cd P && p4 -c ws delete a.lua') && p4Reshuffles('p4 move a b'))
  assert.ok(!p4Reshuffles('p4 edit a.lua && p4 opened') && !p4Reshuffles('git revert HEAD'))
})

test('带写动作时点名的资源文件算要改；只读、只是复制的来源不算', () => {
  for (const [command, want] of [
    [`python -c "wb=load_workbook(r'Data/A.xlsx'); wb.save(r'Data/A.xlsx')"`, ['Data/A.xlsx']],
    ['python dump.py Data/A.xlsx', []],
    ['Copy-Item tmp/x.uasset Content/Hero.uasset', ['Content/Hero.uasset']],
    ['Copy-Item -Path a.uasset -Destination b.uasset -ErrorAction Stop', ['b.uasset']],
    ['curl -o a.png https://x.com/a.png && cp a.png b.png', ['a.png', 'b.png']],
    ['cp "旧 表/道具 1.xlsx" 配置/道具表.xlsx', ['配置/道具表.xlsx']],
    ['cp a.xlsx a.xlsx.bak', []],
    ['cp new@2x.png icon@2x.png', ['icon@2x.png']],
    // 去了哪、是哪个文件看不出来的不猜：猜错会签出别的文件
    ['cd /tmp/w && cp a.png icon.png', ['../../tmp/w/icon.png']],
    ['cd "$X" && cp a.png icon.png', []],
    ['cp a.png ${OUT}/icon.png', []],
    // 签进哪个 changelist 由它自己定
    [`p4 edit -c 5 A.xlsx && python -c "wb.save('A.xlsx')"`, []],
  ] as [string, string[]][])
    assert.deepEqual(writes(command), want, command)
})

test('命令里有一大段连着的字符也马上算完：以前要几十秒，面板和钩子都卡死', () => {
  for (const blob of ['a1'.repeat(100_000), '\\'.repeat(200_000), '"a b '.repeat(40_000)]) {
    const t0 = Date.now()
    shellWrites(`cp a.xlsx b.xlsx; echo ${blob}`, dir)
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} 毫秒`)
  }
})
