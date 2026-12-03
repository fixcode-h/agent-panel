/**
 * 插件的对话类型（插件接口 23，ADR 0096）：只能碰自己的对话、作业进对话的 live.jobs 并能停、固定角色按清单找。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '../../shared/schema.ts'
import {
  configurePluginTasks,
  pluginTaskJobs,
  pluginTasksApi,
  resetPluginTaskJobs,
  stopPluginJob,
  stopPluginJobs,
} from './plugin-tasks.ts'
import { configureProjectGate } from './project-gate.ts'
import { pluginModeRole, pluginRoleLocked } from './task-modes.ts'

const owners: Record<string, string> = { t1: 'ui-design.design', t2: 'blender.model' }
const notes: string[] = []
const sent: string[] = []
configurePluginTasks({
  create: async () => ({ id: 'new' }),
  pluginOf: async (id) => owners[id],
  note: async (id, text) => void notes.push(`${id}:${text}`),
  api: async (_m, p) => void sent.push(p),
})

test('只能碰自己的对话', async () => {
  const api = pluginTasksApi('ui-design')
  assert.equal(await api.exists('t1'), true)
  assert.equal(await api.exists('t2'), false)
  await api.note('t1', { text: '出图完成' })
  assert.deepEqual(notes, ['t1:出图完成'])
  await assert.rejects(api.note('t2', { text: 'x' }), /不归插件/)
  await assert.rejects(api.create({ plugin: 'blender.model', title: 'x' }), /要以/)
  assert.deepEqual(await api.send('t1', '你好'), { ok: true, info: '' })
  assert.deepEqual(sent, ['/tasks/t1/messages'])
})

test('作业进对话的 jobs，停一条、停全部都调 onStop', () => {
  resetPluginTaskJobs()
  const api = pluginTasksApi('ui-design')
  const stopped: string[] = []
  api.busy('t1', { id: 'img', label: '出图', progress: '1/4' }, () => stopped.push('img'))
  api.busy('t1', { id: 'cut', label: '切图' }, () => stopped.push('cut'))
  const jobs = pluginTaskJobs('t1')
  assert.deepEqual(
    jobs.map((j) => [j.id, j.name, j.plugin, j.progress]),
    [
      ['plugin:ui-design:img', '出图', 'ui-design', '1/4'],
      ['plugin:ui-design:cut', '切图', 'ui-design', undefined],
    ],
  )
  // 更新进度不换开始时间
  const started = jobs[0]!.startedAt
  api.busy('t1', { id: 'img', label: '出图', progress: '2/4' })
  assert.equal(pluginTaskJobs('t1')[0]!.startedAt, started)
  assert.equal(stopPluginJob('t1', 'job-1'), false)
  assert.equal(stopPluginJob('t1', 'plugin:ui-design:img'), true)
  assert.deepEqual(stopped, ['img'])
  stopPluginJobs('t1')
  assert.deepEqual(stopped, ['img', 'cut'])
  assert.deepEqual(pluginTaskJobs('t1'), [])
  api.busy('t1', { id: 'x', label: 'x' })
  api.done('t1', 'x')
  assert.deepEqual(pluginTaskJobs('t1'), [])
})

test('固定角色按清单 taskModes 找插件角色的本机副本', () => {
  configureProjectGate({
    projects: async () => [],
    manifest: (id) =>
      id === 'ui-design'
        ? ({ id, name: 'UI 设计', taskModes: [{ id: 'ui-design.design', agent: 'ui-designer' }] } as never)
        : undefined,
    setCapabilities: async () => undefined,
    docRoot: async () => '',
  })
  const agents = [{ id: 'a1', origin: 'builtin:ui-designer', enabled: true }] as unknown as Agent[]
  assert.deepEqual(pluginModeRole('ui-design.design', agents), { agentId: 'a1' })
  assert.equal(pluginModeRole('blender.model', agents), undefined)
  assert.equal(pluginModeRole(undefined, agents), undefined)
  assert.ok('error' in (pluginModeRole('ui-design.design', []) ?? {}))
  assert.equal(pluginRoleLocked('ui-design.design'), true)
  assert.equal(pluginRoleLocked('ui-design.other'), false)
})
