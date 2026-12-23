/** 父对话手上的子对话阶段是新的（报告 B6）：变了说一次、提问前先告诉它、写给子对话的信带现在的阶段 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TaskData, type Task } from '../../../shared/schema.ts'
import { Diagnosis } from '../../../shared/bug/diagnosis-schema.ts'
import type { Orchestra } from '../../../shared/engine/host.ts'
import { afterChildNews } from '../../exec/child-question.ts'
import type { AskReply, CliEvent } from '../../exec/parsers.ts'
import { callOrchTool } from '../../panel-tools/registry.ts'
import type { TasksScope } from '../scope.ts'
import { createChildNews, withStage } from './stage-news.ts'

const at = '2026-12-23T08:00:00.000Z'
const kid = (id: string, title: string): Task => ({
  ...TaskData.parse({
    projectId: 'p',
    title,
    mode: 'chat',
    status: 'done',
    parentTaskId: 'top',
    bug: { kind: 'report', diagnoses: [Diagnosis.parse({ id: 'd1', version: 1, rev: 1, phase: 'plan', at })] },
  }),
  id,
  createdAt: at,
  updatedAt: at,
})
const scope = (kids: Task[]) =>
  ({
    live: new Map(),
    store: { childrenOf: async () => kids },
    deps: { agents: { list: async () => [] } },
  }) as unknown as TasksScope
const approve = (k: Task) => (k.bug!.diagnoses!.at(-1)!.status = 'approved')

test('子对话的阶段变了才说一次；用户在子对话里点了确认，父对话下一次调面板工具就知道', async () => {
  const a = kid('a', '卡死')
  const b = kid('b', '闪退')
  const news = createChildNews(scope([a, b]), 'top', [])
  const orch = { childNews: () => news(), status: () => '没有在跑的' } as unknown as Orchestra
  const call = async () => (await callOrchTool(orch, 'get_status', {})).content.map((c) => c.text)
  // 第一次见到的是提示词里列过的，不重复说
  assert.deepEqual(await call(), ['没有在跑的'])
  approve(a)
  const [own, extra, ...rest] = await call()
  assert.equal(own, '没有在跑的')
  assert.deepEqual(rest, [])
  assert.equal(
    extra,
    '【面板附：子对话的最新阶段】\n- 「卡死」（id a）：诊断第 1 版（修复方案）：用户已确认根因、修复方案，还没确认修复',
  )
  assert.equal((await call()).length, 1)
  // 已经收尾的不再说
  approve(b)
  b.resolved = true
  assert.equal((await call()).length, 1)
})

test('父对话按旧状态提的问题先交回去一次，对照之后原样再问就弹给用户；评审、测试的进度不拦提问', async () => {
  const a = kid('a', '卡死')
  const news = createChildNews(scope([a]), 'top', [])
  await news()
  const got: AskReply[] = []
  let shown = 0
  const ask = () =>
    afterChildNews(
      { type: 'ask', kind: 'question', title: '先交诊断报告吗', reply: (r: AskReply) => void got.push(r) } as Extract<
        CliEvent,
        { type: 'ask' }
      >,
      news,
      () => void shown++,
      () => {},
    )
  a.testRuns = [{ stepId: 't', stepName: '单测', by: 'self', ok: true, durationMs: 1, tries: 1, at }]
  await ask()
  assert.equal(shown, 1)
  approve(a)
  await ask()
  assert.equal(shown, 1)
  assert.equal(got[0].allow, false)
  assert.match(got[0].message!, /还没有交给用户[\s\S]*用户已确认根因、修复方案[\s\S]*原样再问一次/)
  await ask()
  assert.equal(shown, 2)
})

test('父对话写给子对话的信末尾带它现在的阶段，没变就不再带', async () => {
  const a = kid('letter-a', '卡死')
  const sc = scope([a])
  assert.match(
    await withStage(sc, a, '方案确认了就开始改'),
    /^方案确认了就开始改\n\n（面板附：你现在的阶段是：诊断第 1 版（修复方案）在等用户确认/,
  )
  assert.equal(await withStage(sc, a, '注意别动接口'), '注意别动接口')
  approve(a)
  assert.match(await withStage(sc, a, '改完跑单测'), /用户已确认根因、修复方案，还没确认修复/)
})
