import assert from 'node:assert/strict'
import test from 'node:test'
import { runStyleChecks, styleCheckText } from './style-checks.ts'

const lines = (s: string) => s.replace(/^\n/, '').split('\n')
const keys = (file: string, added: string, before = '') =>
  runStyleChecks(file, { added: lines(added), before }).map((f) => f.key)

test('Lua：self 成员没在 ---@field 里声明就提醒，声明过的、只读的不算', () => {
  const before = '---@class ZoneMgr\n---@field State number 当前阶段\nlocal ZoneMgr = Class("ZoneMgr")\n'
  const found = runStyleChecks('Script/ZoneMgr.lua', {
    added: lines(`
function ZoneMgr:Init()
    self.State = 0
    self.Session = {}
    self._Timers = {}
    if self.Widget == nil then return end
end`),
    before,
  })
  assert.deepEqual(
    found.map((f) => f.key),
    ['lua-fields:fields:Session,_Timers'],
  )
  assert.match(found[0]!.text, /`Session`、`_Timers` 没声明：补进类声明的 `---@field`/)
  // 文件里没有 ---@class：连类声明一起提醒
  assert.match(
    runStyleChecks('a.lua', { added: ['    self.Count = 1'], before: 'local M = {}' })[0]!.text,
    /`---@class` 声明（现在没有）/,
  )
  // 不是 .lua 不查
  assert.deepEqual(keys('a.ts', '    self.Count = 1'), [])
})

test('Lua：函数说明超过两行提醒，---@param 这类注解不算行数', () => {
  assert.deepEqual(
    keys(
      'a.lua',
      `
--- 接受前置对话后启动玩法
--- 广播 Ready 后停住
--- 等外部调 NotifyReadyFinished 才进开场动效
---@param ConfigID integer
function M:StartGameplay(ConfigID)
end`,
    ),
    ['lua-doc:doc:M:StartGameplay'],
  )
  assert.deepEqual(
    keys(
      'a.lua',
      `
--- 进入区域，配置缺失时返回 false
---@param zoneId integer
---@return boolean
function M:EnterZone(zoneId)
end`,
    ),
    [],
  )
})

test('Lua：步骤编号、改动记录、横幅、注释掉的代码各提醒一次', () => {
  const k = keys(
    'a.lua',
    `
function M:Exit()
    -- 1. 停掉定时器
    -- 本局是否已隐藏交互物（A2：进入玩法隐藏、退出恢复）
    -- 保持原来的 0.2 秒观感
    --------------------------------------
    -- self:ClearTimers()
    -- 2. 复位
end`,
  )
  assert.deepEqual(k, ['lua-noise:step', 'lua-noise:history', 'lua-noise:banner', 'lua-noise:dead-code'])
  // 写原因的正常注释不算
  assert.deepEqual(keys('a.lua', '    -- 回调到达时控件可能已销毁，所以再判一次 IsValid'), [])
})

test('Lua：新增行里注释超过三成提醒，行数少的不算', () => {
  const body = Array.from({ length: 10 }, (_, i) => `    -- 说明 ${i}\n    local v${i} = ${i}`).join('\n')
  assert.ok(keys('a.lua', `function M:F()\n${body}\nend`).includes('lua-ratio:ratio'))
  assert.ok(!keys('a.lua', '    -- 说明\n    local v = 1').includes('lua-ratio:ratio'))
})

test('Lua：函数一进来就打普通日志算入口日志，LogWarn / LogError 不算', () => {
  assert.deepEqual(
    keys(
      'a.lua',
      `
function M:NotifyReadyFinished()
    _SP.Logger.Log(string.format("[RewardSystem] M=>NotifyReadyFinished  进入 state=%s", self.State))
end
function M:Check(id)
    _SP.Logger.LogWarn("[RewardSystem] M=>Check  找不到配置 id=" .. tostring(id))
end`,
    ),
    ['lua-entry-log:entry-log:M:NotifyReadyFinished'],
  )
})

test('结构：布尔状态成员加上这次的到 3 个才提醒，已有的再赋值不算；所有认得的语言都查', () => {
  const before = '    self.bA = false\n    self.bB = false'
  const flags = (file: string, added: string, b = before) =>
    keys(file, added, b).filter((k) => k.startsWith('struct-flags'))
  assert.deepEqual(flags('a.lua', '    self.bC = false'), ['struct-flags:flags'])
  assert.deepEqual(flags('a.lua', '    self.bA = true'), [])
  assert.deepEqual(flags('a.lua', '    self.bC = false', '    self.bA = false'), [])
  assert.deepEqual(flags('web/a.ts', '    this.sent = true', '    this.loading = false\n    this.loaded = true'), [
    'struct-flags:flags',
  ])
  assert.deepEqual(flags('Source/A/Public/A.h', '\tbool bSent;', '\tbool bA;\n\tuint8 bB : 1;'), ['struct-flags:flags'])
})

test('结构：往已有文件一次新加两个以上函数、或者文件里函数已经很多时提醒；新文件和只加一个的不提醒', () => {
  const grow = (file: string, added: string, before: string) =>
    keys(file, added, before).filter((k) => k.startsWith('struct-grow'))
  const before = 'function M:Start()\nend'
  assert.deepEqual(grow('a.lua', 'function M:PlayCamera()\nend\nfunction M:StopCamera()\nend', before), [
    'struct-grow:grow',
  ])
  assert.deepEqual(grow('a.lua', 'function M:PlayCamera()\nend', before), [])
  assert.deepEqual(grow('a.lua', 'function M:PlayCamera()\nend\nfunction M:StopCamera()\nend', ''), [])
  const busy = Array.from({ length: 15 }, (_, i) => `function M:F${i}()\nend`).join('\n')
  assert.deepEqual(grow('a.lua', 'function M:PlayCamera()\nend', busy), ['struct-grow:grow'])
  assert.deepEqual(grow('README.md', 'function M:A()\nfunction M:B()', before), [])
})

test('结构提醒和风格问题分开写：结构的是建议，由 Agent 判断', () => {
  const f = runStyleChecks('a.lua', {
    added: lines('function M:PlayCamera()\n    self.bC = false\nend\nfunction M:StopCamera()\nend'),
    before: 'function M:Start()\n    self.bA = false\n    self.bB = true\nend',
  })
  const text = styleCheckText('a.lua', f)
  assert.match(text, /先对一下结构（按 lua-architecture，由你判断要不要动）/)
  assert.match(text, /新加状态标记 `bC`（文件里已有 `bA`、`bB`）/)
  assert.match(text, /文件长不是问题/)
})

test('Lua：Tick 里新建 table / 闭包、拆成续行、函数里 require、全局变量', () => {
  assert.deepEqual(
    keys(
      'a.lua',
      `
function M:OnCoreTick(DeltaTime)
    local Snapshot = {}
end
function M:Other()
    local t = {}
end`,
    ),
    ['lua-tick:tick:OnCoreTick'],
  )
  assert.deepEqual(keys('a.lua', '    _SP.Logger.LogWarn(\n        "[A] M=>F  x")'), ['lua-wrap:log-wrap'])
  assert.deepEqual(keys('a.lua', '    return a == 1\n        or a == 2'), ['lua-wrap:cond-wrap'])
  assert.deepEqual(keys('a.lua', '    local SMC = require("Module/SMC")'), ['lua-module:require'])
  assert.deepEqual(keys('a.lua', 'Count = 0', 'local M = {}'), ['lua-module:global:Count'])
  assert.deepEqual(keys('a.lua', 'M = {}', 'local M'), [])
})

test('提醒文字：点名技能，超过 6 条只写条数', () => {
  const f = Array.from({ length: 8 }, (_, i) => ({ text: `问题 ${i}`, skill: 'lua-code-style' }))
  const text = styleCheckText('Script/a.lua', f)
  assert.match(text, /`Script\/a\.lua` 这次的改动不符合 lua-code-style/)
  assert.match(text, /另有 2 条同类问题/)
  assert.equal(styleCheckText('a.lua', []), '')
})
