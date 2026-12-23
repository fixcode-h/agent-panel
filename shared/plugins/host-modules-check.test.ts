/**
 * 插件用到的开放模块和面板清单核对（插件框架改进 B1）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import HOST_MODULES from './host-modules.json'
import REMOVED_MODULES from './host-modules-removed.json'
import { deprecatedModulesNote, hostModulesProblem, missingHostModules, usesHostModule } from './host-modules-check.ts'

const list = { web: ['web/src/lib/api'], server: ['server/log'], serverPackages: ['zod'] }

test('用到的模块面板都开放了（含第三方包）：不缺', () => {
  assert.deepEqual(
    missingHostModules({ hostModules: { web: ['web/src/lib/api'], server: ['server/log', 'zod'] } }, list),
    [],
  )
})

test('旧插件没写 hostModules：不核对', () => {
  assert.deepEqual(missingHostModules({}, list), [])
})

test('缺的模块面板以前开放过、后来去掉了：说插件太旧，不许叫人去升级面板', () => {
  const removed = { web: ['web/src/lib/old'], server: ['server/old'] }
  const miss = missingHostModules(
    { hostModules: { web: ['web/src/lib/api', 'web/src/lib/old'], server: ['zod', 'server/old'] } },
    list,
  )
  const p = hostModulesProblem(miss, removed)!
  assert.equal(p.fix, 'plugin')
  assert.match(p.error, /web:web\/src\/lib\/old、server:server\/old.*要升级插件/)
  assert.doesNotMatch(p.error, /请先升级面板|面板太旧/)
})

test('一部分去掉过、一部分没见过：照样是插件旧（两个都有的面板只会更早），只列确实去掉的', () => {
  const p = hostModulesProblem(
    missingHostModules({ hostModules: { web: ['web/src/lib/old', 'web/src/lib/x'] } }, list),
    { web: ['web/src/lib/old'] },
  )!
  assert.equal(p.fix, 'plugin')
  assert.match(p.error, /web:web\/src\/lib\/old/)
  assert.doesNotMatch(p.error, /lib\/x/)
})

test('一个都没见过：分不清谁旧，升级面板、升级插件两种都说；多的写个数；不缺就没有问题', () => {
  const server = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((x) => `server/${x}`)
  const p = hostModulesProblem(missingHostModules({ hostModules: { server } }, list), {})!
  assert.equal(p.fix, 'unsure')
  assert.match(p.error, /server:server\/n5.*等 6 个.*升级面板.*升级插件/)
  assert.doesNotMatch(p.error, /n6/)
  assert.equal(hostModulesProblem([]), undefined)
})

test('去掉过的模块记在清单旁边：现在开放着的不会还记成「去掉了」（同步靠 gen:host-modules）', () => {
  const open = HOST_MODULES as Record<string, string[]>
  const gone = REMOVED_MODULES as Record<string, string[]>
  for (const side of ['web', 'server'])
    assert.deepEqual(
      gone[side].filter((k) => open[side].includes(k) || open[`${side}Packages`].includes(k)),
      [],
    )
  // 12 月去掉 ComfyUI、语音输入时删的那些：旧的 UI 设计、视频插件就是缺它们
  for (const k of ['shared/local-image', 'shared/moss']) assert.ok(gone.web.includes(k), k)
})

test('用到准备去掉的模块：只提醒，照常能装；没用到、没写 hostModules 的不提醒', () => {
  const lists = [{ web: ['web/a', 'shared/both'], server: ['shared/both'] }]
  const note = (web: string[], server: string[] = []) => deprecatedModulesNote({ hostModules: { web, server } }, lists)
  assert.match(note(['web/a', 'web/ok']), /准备去掉的模块 web\/a：/)
  assert.equal(note(['shared/both'], ['shared/both']).split('shared/both').length - 1, 1, '两端都用同一个只说一次')
  assert.equal(note(['web/ok'], ['web/a']), '', '按端认')
  assert.equal(deprecatedModulesNote({}, lists), '')
  // 真的清单：标了的还开放着，用到它的插件不会被拒装
  const m = { hostModules: { web: ['web/src/components/chat/ConversationShell'], server: ['server/slash'] } }
  assert.match(deprecatedModulesNote(m), /ConversationShell、server\/slash/)
  assert.deepEqual(missingHostModules(m), [])
})

test('有没有声明要用某个模块：网页、服务端哪边写了都算；没写 hostModules 的不算', () => {
  const styles = ['server/styles', 'web/src/components/ui/style-picker']
  assert.equal(usesHostModule({ hostModules: { server: ['server/log', 'server/styles'] } }, styles), true)
  assert.equal(usesHostModule({ hostModules: { web: ['web/src/components/ui/style-picker'] } }, styles), true)
  assert.equal(usesHostModule({ hostModules: { web: ['web/src/lib/api'], server: ['zod'] } }, styles), false)
  assert.equal(usesHostModule({}, styles), false)
})
