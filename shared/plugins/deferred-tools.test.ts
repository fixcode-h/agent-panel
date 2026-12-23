import assert from 'node:assert/strict'
import test from 'node:test'
import { splitDeferred } from '../panel-tools.ts'
import { deferredIn, moreToolsArgs, pluginCallIn, pluginToolRef, pluginToolsText } from './deferred-tools.ts'
import { setInstalledPlugins } from './index.ts'
import { PluginManifest } from './types.ts'

const manifest = (id: string, mcpServers: string[], toolNames: Record<string, string>) =>
  PluginManifest.parse({ id, name: id, version: '1.0.0', mcpServers, toolNames }) as never

test.before(() =>
  setInstalledPlugins([
    manifest('ue', ['ue'], { ue_set: '改属性', ue_status: '看状态' }),
    manifest('blender', ['blender', 'blender-model'], { render: '渲染' }),
  ]),
)
test.after(() => setInstalledPlugins([]))

test('只在写了的父对话模式里收；没有模式的对话（子对话、子任务、节点）一律不收', () => {
  const x = { deferFor: ['coordinate'] }
  assert.equal(deferredIn(x, 'coordinate'), true)
  assert.equal(deferredIn(x, 'solo'), false)
  assert.equal(deferredIn(x, undefined), false)
  assert.equal(deferredIn({}, 'coordinate'), false, '没写 deferFor 的插件照旧直接列出')
})

test('more_tools 的说明里留着每个工具的名字和一句话作用', () => {
  const text = pluginToolsText([
    { server: 'ue', tool: { name: 'ue_set', guide: { title: '改属性', summary: '改 Actor 的属性' } } },
    { server: 'ue', tool: { name: 'ue_log', description: '看日志。还有别的。' } },
  ])
  assert.match(text, /ue\/ue_set（改属性：改 Actor 的属性）、ue\/ue_log（看日志。）/)
  assert.match(text, /name 写「服务\/工具」/)
  assert.equal(pluginToolsText([]), '')
  // 面板自己的工具一个都不用收时，有插件工具也要加入口；没有就一个字不多
  const own = [{ name: 'end_turn', description: '' }]
  assert.deepEqual(
    splitDeferred(own, [], [], text).listed.map((x) => x.name),
    ['end_turn', 'more_tools'],
  )
  assert.equal(splitDeferred(own).listed.length, 1)
})

test('name 认三种写法：服务/工具、带前缀的全名、裸名字', () => {
  const want = { server: 'ue', tool: 'ue_set' }
  assert.deepEqual(pluginToolRef('ue/ue_set'), want)
  assert.deepEqual(pluginToolRef(' mcp__ue__ue_set '), want)
  assert.deepEqual(pluginToolRef('ue_set'), want)
  assert.deepEqual(pluginToolRef('ue/'), { server: 'ue', tool: '' })
  assert.equal(pluginToolRef('idea/lua_code'), undefined, '别家经代理的服务不算')
  assert.equal(pluginToolRef('check_background'), undefined, '面板自己的工具不算')
  assert.equal(pluginToolRef('render'), undefined, '一个插件几个服务时裸名字认不准，不猜')
  assert.equal(pluginToolRef(undefined), undefined)
})

test('经 more_tools 的调用认成插件工具本身；只查用法的不算', () => {
  const input = { name: 'ue/ue_set', arguments: { target: 'Light' } }
  const want = { server: 'ue', tool: 'ue_set', args: { target: 'Light' } }
  assert.deepEqual(pluginCallIn('mcp__panel__more_tools', input), want)
  assert.deepEqual(pluginCallIn('more_tools', { ...input, arguments: '{"target":"Light"}' }), want, '写成 JSON 字符串')
  assert.equal(pluginCallIn('mcp__panel__more_tools', { name: 'ue/ue_set' }), undefined)
  assert.equal(pluginCallIn('mcp__panel__more_tools', { name: 'ue/', arguments: {} }), undefined)
  assert.equal(pluginCallIn('mcp__panel__more_tools', { name: 'check_background', arguments: {} }), undefined)
  assert.equal(pluginCallIn('mcp__ue__ue_set', { target: 'Light' }), undefined, '本来就是直接调的')
  assert.deepEqual(moreToolsArgs('不是 JSON'), {})
  assert.deepEqual(moreToolsArgs([1]), {})
})
