/**
 * 一轮失败后换备用供应商（server/tasks/quota-resume.ts）：真的存储和设置，运行、继续、检测 CLI 是假的。
 * 判定本身见 shared/quota-resume.test.ts；真服务端 + 假 CLI 走一遍的见 scripts/e2e/03-chat.mjs、02-workflow.mjs。
 * 运行：npx tsx --test server/tasks/quota-resume.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { CliStatus, Task as TaskT } from '../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = path.join(mkdtempSync(path.join(tmpdir(), 'quota-resume-')), 'data')

const { createTaskStore } = await import('./store.ts')
const { createQuotaResume } = await import('./quota-resume.ts')
const { noteRunAt } = await import('../exec/run-key.ts')
const { noteSpend } = await import('../usage/ledger.ts')
const { saveSettings } = await import('../settings.ts')
const { TaskData, TaskMessage, TaskStep } = await import('../../shared/schema.ts')
const { Settings } = await import('../../shared/settings-schema.ts')
const { agentRun, runKeyOf } = await import('../../shared/settings.ts')
const { agentRunWith, convRun } = await import('../../shared/providers/redirect.ts')
const { classifyError } = await import('../../shared/alerts.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const api = (id: string, name: string, protocol: string, models: string[]) => ({
  id,
  name,
  apiKey: 'your-api-key',
  protocol,
  baseUrl: `https://${id}.example.com`,
  models,
})
/** 主供应商 DeepSeek（Claude Code 跑），备用依次是 Grok（只有 Pi 能跑）、Kimi（Claude Code 跑） */
const settings = (more: object = {}) =>
  Settings.parse({
    language: 'zh',
    apis: [
      api('ds', 'DeepSeek', 'anthropic', ['ds-pro', 'ds-flash']),
      api('xa', 'xAI Grok', 'openai-chat', ['grok-5']),
      api('km', 'Kimi', 'anthropic', ['kimi-k3']),
    ],
    quotaResume: {
      fallback: true,
      order: ['ds::ds-flash', 'xa::grok-5', 'km::kimi-k3'].map((model) => ({ cli: '', model })),
    },
    ...more,
  })

const store = createTaskStore()
const live = new Map<string, { task: TaskT; rev: number }>()
const resumed: string[] = []
const letters: string[] = []
let resumeOk = true
let installed = ['claude', 'pi']
/** 检测 CLI 那一步：测试在这里插进「等的时候用户做的事」 */
let during: (() => Promise<unknown>) | undefined
const quota = createQuotaResume(
  {
    store,
    live,
    shuttingDown: false,
    deps: { agents: { list: async () => [] } },
    flowRuns: { afterTurn: async (task: TaskT) => void letters.push(task.id) },
    routes: {
      request: async (url: string, o: RequestInit) => {
        resumed.push(`${url} ${o.body}`)
        return resumeOk ? new Response('{}') : new Response('{"error":"起不来"}', { status: 409 })
      },
    },
  } as never,
  async () => {
    await during?.()
    return ['claude', 'pi'].map((id) => ({ id, enabled: true, installed: installed.includes(id) })) as CliStatus[]
  },
)

const at = '2026-01-01T00:00:00.000Z'
const user = TaskMessage.parse({ id: 'u1', role: 'user', text: '做', at })
const failMsg = (detail: string, step = '') =>
  TaskMessage.parse({
    id: `e-${step}`,
    role: 'system',
    step,
    text: detail,
    error: true,
    alert: { kind: classifyError(detail), level: 'error', detail },
    at,
  })
/** 登记「这次用的是谁」，和真的启动时一样按设置算 */
const ran = (taskId: string, step: string, model: string, s = settings()) => {
  const run = agentRun({ cli: '', model }, s)
  noteRunAt({ taskId, step, key: runKeyOf(run, s), cli: run.cli, model: run.model, api: run.api })()
}
const DOWN = 'API Error: 503 {"error":{"message":"Service Unavailable"}}'

async function chat(detail = DOWN, more: object = {}) {
  const task = await store.create(
    TaskData.parse({
      projectId: '',
      title: '对话',
      mode: 'chat',
      status: 'failed',
      model: 'ds::ds-pro',
      messages: [user, failMsg(detail)],
      ...more,
    }),
  )
  ran(task.id, '', 'ds::ds-pro')
  return task.id
}
const read = async (id: string) => (await store.get(id))!
const lastLine = async (id: string) => (await read(id)).messages.at(-1)!.text
const none = { id: '', cli: '', model: '', effort: '' }

test('对话断在供应商上：只记改道，下一轮按它换；没装的跳过并说明；同一家别的模型不试', async () => {
  await saveSettings(settings())
  resumed.length = 0
  installed = ['claude']
  const id = await chat()
  assert.equal(await quota.quotaAfterFail(id), true)
  const task = await read(id)
  assert.deepEqual([task.cli, task.model], ['', 'ds::ds-pro'], '对话自己选的不动，换回去就是它')
  const run = convRun(none, task, settings())
  assert.deepEqual([run.api, run.model, run.swapped], ['km', 'kimi-k3', 'ds::ds-pro'])
  assert.deepEqual(resumed, [`/${id}/resume {"auto":true}`])
  const line = await lastLine(id)
  assert.match(line, /^DeepSeek 连不上（503），按备用顺序换成 Kimi · kimi-k3 接着做/)
  assert.match(line, /跳过了 xAI Grok · grok-5：.*没有装/)
  assert.doesNotMatch(line, /ds-flash/)
  installed = ['claude', 'pi']
})

test('排在前面的备用没填密钥：跳过它用后面能用的，不换过去停在报错上', async () => {
  const s = settings()
  s.apis.push({ ...s.apis[2], id: 'gl', name: 'GLM', apiKey: '', models: ['glm-5'] })
  s.quotaResume.order.unshift({ ...s.quotaResume.order[0], model: 'gl::glm-5' })
  s.quotaResume.order = s.quotaResume.order.filter((f) => !f.model.startsWith('xa'))
  await saveSettings(s)
  const id = await chat()
  assert.equal(await quota.quotaAfterFail(id), true)
  assert.match(await lastLine(id), /换成 Kimi · kimi-k3 接着做.*跳过了 GLM · glm-5：GLM 还没填密钥/)
})

test('换到没有确认环节的 CLI 时，同一行写明之后不会问；密钥无效这类不换', async () => {
  await saveSettings(settings())
  const id = await chat()
  await quota.quotaAfterFail(id)
  assert.match(await lastLine(id), /换成 xAI Grok · grok-5 接着做。.*执行命令前不会问你/)
  const auth = await chat('API Error: 401 invalid api key')
  assert.equal(await quota.quotaAfterFail(auth), false)
  assert.equal((await read(auth)).messages.length, 2, '什么都不写')
})

test('都用过了、没能拉起来：写明原因，返回没接手', async () => {
  await saveSettings(settings({ quotaResume: { fallback: true, order: [{ cli: '', model: 'km::kimi-k3' }] } }))
  const id = await chat()
  resumeOk = false
  assert.equal(await quota.quotaAfterFail(id), false)
  assert.match(await lastLine(id), /自动继续没能开始：起不来/)
  resumeOk = true
  // 换到的备用也断了
  ran(id, '', 'km::kimi-k3')
  await store.edit(id, (x) => ({ messages: [...x.messages, failMsg(DOWN)] }))
  assert.equal(await quota.quotaAfterFail(id), false)
  assert.match(await lastLine(id), /^Kimi 连不上（503）：备用顺序里的都用过了/)
})

/** 停在失败节点上的工作流运行：两个节点并行，失败的是 n1 */
async function run(detail = DOWN) {
  const step = (id: string, status: string) =>
    TaskStep.parse({ id, nodeId: id, flowId: 'main', title: id, agentId: '', status })
  const task = await store.create(
    TaskData.parse({
      projectId: '',
      title: '运行',
      mode: 'workflow',
      status: 'failed',
      steps: [step('n1', 'failed'), step('n2', 'done')],
      flowRun: { owner: 'parent', workflowName: 'w', input: 'x', phase: 'failed' },
      messages: [
        failMsg(detail, 'n1'),
        TaskMessage.parse({
          id: 'end',
          role: 'system',
          text: 'n1 执行失败，原因见节点里的错误',
          error: true,
          transient: true,
          alert: { kind: 'cli_exit', level: 'error', detail: '' },
          at,
        }),
      ],
    }),
  )
  ran(task.id, 'n1', 'ds::ds-pro')
  ran(task.id, 'n2', 'km::kimi-k3')
  return task.id
}

test('工作流节点断了：按这个节点用的那家换，从失败的节点接着跑；没接上的由调用方给父对话写信', async () => {
  await saveSettings(settings())
  resumed.length = 0
  const id = await run()
  assert.equal(await quota.quotaAfterFail(id), true)
  const { quotaResume } = await read(id)
  assert.equal(agentRunWith({ cli: '', model: 'ds::ds-pro' }, settings(), quotaResume?.swaps).api, 'xa')
  assert.equal(agentRunWith({ cli: '', model: 'km::kimi-k3' }, settings(), quotaResume?.swaps).swapped, undefined)
  assert.deepEqual(resumed, [`/${id}/resume {"auto":true}`])
  // 用户已经结束了这次运行：不替他接着跑
  const over = await run()
  await store.edit(over, { flowClosed: true })
  assert.equal(await quota.quotaAfterFail(over), false)
  // 节点自己的失败（不是供应商的问题）不换
  assert.equal(await quota.quotaAfterFail(await run('验收没通过')), false)
  assert.equal(resumed.length, 1)
})

test('等到点继续的工作流运行：到点没接上，给父对话补失败信', async () => {
  await saveSettings(settings({ quotaResume: { waitReset: true } }))
  const id = await run(`Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + 3600}`)
  ran(id, 'n1', 'account:claude::opus')
  assert.equal(await quota.quotaAfterFail(id), true)
  assert.match(await lastLine(id), /^Claude Code 账号 · opus 额度用完：预计 .* 恢复，到点自动继续$/)
  // 面板重启：计时器没了，重新排上；这时已经到点
  quota.disarmQuota()
  letters.length = 0
  await store.edit(id, (x) => ({ quotaResume: { ...x.quotaResume!, until: new Date().toISOString() } }))
  resumeOk = false
  await quota.armQuota()
  for (let i = 0; i < 100 && !letters.length; i++) await new Promise((r) => setTimeout(r, 20))
  resumeOk = true
  quota.disarmQuota()
  assert.deepEqual(letters, [id])
  assert.equal((await read(id)).quotaResume?.until, undefined)
})

test('子任务断了：只记改道、写一行、告诉派它的 Agent，不替它重跑；同时断的第二个不再写', async () => {
  await saveSettings(settings())
  resumed.length = 0
  const step = (id: string) =>
    TaskStep.parse({ id, title: `子任务${id}`, agentId: '', status: 'running', parentId: 'main' })
  const id = await chat('', { status: 'running', messages: [user], steps: [step('h1'), step('h2')] })
  const entry = { task: await read(id), rev: 0 }
  live.set(id, entry)
  for (const h of ['h1', 'h2']) {
    ran(id, h, 'ds::ds-flash')
    await store.edit(id, (x) => ({ messages: [...x.messages, failMsg(DOWN, h)] }))
  }
  const told = await quota.quotaHelperFail(id, 'h1')
  assert.match(told, /DeepSeek · ds-flash 临时换成 xAI Grok · grok-5/)
  assert.equal(await quota.quotaHelperFail(id, 'h2'), told)
  live.delete(id)
  const task = await read(id)
  assert.equal(task.messages.filter((m) => /按备用顺序改用 xAI Grok/.test(m.text)).length, 1)
  assert.deepEqual([task.quotaResume?.swaps?.length, task.quotaResume?.n, resumed.length], [1, 0, 0])
  assert.equal(convRun(none, task, settings()).api, 'xa', '这个对话里别的调用之后也换过去')
  assert.ok(entry.rev > 0, '正在看这个对话的页面要收到')
})

test('等的时候用户自己换了模型、点了换回去：不管了', async () => {
  await saveSettings(settings())
  resumed.length = 0
  for (const mine of [{ model: 'km::kimi-k3' }, { quotaResume: { input: 'u1', n: 1, tried: [] } }]) {
    const id = await chat(DOWN, {
      quotaResume: {
        input: 'u1',
        n: 1,
        tried: [],
        swaps: [{ from: 'zz::*', to: { cli: '', model: 'ds::ds-pro' }, at }],
      },
    })
    during = () => store.edit(id, mine)
    assert.equal(await quota.quotaAfterFail(id), false)
    during = undefined
    const task = await read(id)
    assert.equal(task.messages.length, 2)
    if (mine.model) assert.equal(task.model, mine.model)
  }
  assert.deepEqual(resumed, [])
})

test('到全局花费上限：走供应商的不换；用账号跑的断了，备用里走供应商的跳过并说明', async () => {
  const capped = settings({ spend: { cap: 1, currency: 'CNY' } })
  await saveSettings(capped)
  await noteSpend({
    api: 'ds',
    cli: 'claude',
    model: 'ds-pro',
    currency: 'CNY',
    price: 'user',
    cost: 5,
    job: 'chat',
  } as never)
  const id = await chat('已经到了全局花费上限 ¥1.00（花了 ¥503.20）')
  await store.edit(id, (x) => ({ messages: [x.messages[0], failMsg(DOWN)] }))
  assert.equal(await quota.quotaAfterFail(id), false)
  assert.equal((await read(id)).quotaResume?.swaps, undefined)
  const own = await chat()
  ran(own, '', 'account:claude::opus', capped)
  assert.equal(await quota.quotaAfterFail(own), false)
  assert.match(
    await lastLine(own),
    /^Claude Code 账号 连不上（503）：备用顺序里没有能接着用的.*跳过了 Kimi · kimi-k3：.*上限/,
  )
})
