/**
 * 界面检查分片：等你操作带到达条件（ADR 0093）。
 * 父对话挂一件「进到家装预览界面」，插件盯着三条条件、两条已成立：
 * ① 展开的卡片列出三条，成立的打勾，写「全部成立时自动交给它」；有「录一段给它」，录制中换成录制中的说明；
 * ② 收起成一行时带 2/3；
 * ③ 用户手动点「完成了」：卡片消失，交给它的那句写明哪条当时还没成立。
 * 连真实服务端跑（harness.mjs 的 runRealShard），预置数据由 seed/load.mjs 装进去，不依赖别的分片
 */

import { runRealShard } from './harness.mjs'
import { patchData, seedDemo } from './seed/load.mjs'
import { openCartTask, taskPageHelpers } from './task-page.mjs'

async function seed(p) {
  await p.evaluate((k) => {
    const db = JSON.parse(localStorage.getItem(k))
    const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
    const at = new Date(Date.now() - 3 * 60_000).toISOString()
    parent.userActions = [
      {
        id: 'ui-arrival-1',
        title: '进到家装预览界面，选中厨房台面',
        why: '要在真实流程里看换色后切走再切回时的槽位状态',
        collect: { steps: ['点运行（PIE）进家园', '打开家装，进预览界面', '选中厨房台面'], kind: 'confirm' },
        fallback: '先用构造故障的结果',
        until: { by: 'ue', label: '到家装预览界面并选中台面', pie: true, all: [{}] },
        arrival: {
          items: [
            { label: '在 PIE 里 · 地图含 Dun_Home', ok: true, actual: 'Dun_Home_P' },
            { label: '界面 WBP_HomeDecoration 打开', ok: true },
            { label: 'Selected.Name = 厨房台面', ok: false, actual: '没有选中' },
          ],
          arrived: false,
          error: '',
          at,
        },
        status: 'waiting',
        at,
      },
    ]
    localStorage.setItem(k, JSON.stringify(db))
  }, 'agent-panel-demo-v3')
  await p.reload()
}

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { check, errors, settle } = api
  const p = await openCartTask(api)
  const { backToTask } = taskPageHelpers(p, api)
  await seed(p)
  await backToTask()
  const card = p.getByRole('region', { name: '等你操作' })
  await card.waitFor({ timeout: 10000 }).catch(() => errors.push('到达条件：输入框上方没有等你操作的卡片'))
  await settle(p)
  for (const text of [
    '到家装预览界面并选中台面',
    'Dun_Home_P',
    'Selected.Name = 厨房台面',
    '没有选中',
    '全部成立时自动交给它',
  ])
    if (!(await card.getByText(text, { exact: false }).count())) errors.push(`到达条件：卡片上没有「${text}」`)
  const ok = await card.getByLabel('已成立').count()
  const no = await card.getByLabel('还没成立').count()
  if (ok !== 2 || no !== 1) errors.push(`到达条件：打勾 ${ok} 条、没成立 ${no} 条，应当是 2 和 1`)
  await check(p, '等你操作-到达条件', ['到家装预览界面并选中台面', '录一段给它'])

  // 录制中：卡片换成录制中的说明，按钮收起。真的开始录要有在判断条件的插件（UE 插件那边测），
  // 这里直接把「正在录」记到那件事上，只看卡片怎么显示
  await patchData(api.api, (db) => {
    const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
    parent.userActions[0].recording = '正在录你的操作（GameTest 录制分组「到玩法点」），完成时交给它'
  })
  await p.reload()
  await backToTask()
  await card
    .getByText('正在录你的操作', { exact: false })
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('到达条件：录制中时卡片上没有录制中的说明'))
  if (await card.getByRole('button', { name: '录一段给它' }).count())
    errors.push('到达条件：开始录了，「录一段给它」按钮还在')

  // 收起：一行里带 2/3
  await card.getByRole('button', { name: '收起' }).click()
  await settle(p)
  const row = p.getByRole('status', { name: '等你操作' })
  if (!(await row.getByText('2/3').count())) errors.push('到达条件：收起后那一行没有 2/3')
  await check(p, '等你操作-到达条件-收起', ['2/3'])

  // 手动点完成：交给它的话写明哪条还没成立
  await row.getByRole('button', { name: '完成了' }).click()
  const said = p.getByText('这几条当时还没成立：Selected.Name = 厨房台面（没有选中）', { exact: false }).first()
  // 假 CLI 不到一秒就答完，这句跟着这一轮的过程收起来：已经收起的点开再看，不靠抢在收起之前看到
  const answered = p.getByText('个字符的任务描述', { exact: false }).last()
  await answered.waitFor({ timeout: 10000 }).catch(() => errors.push('到达条件：手动点完成后没有接着回复'))
  await settle(p)
  if (!(await said.isVisible())) await p.getByRole('button', { name: '展开过程' }).last().click()
  await said.waitFor({ timeout: 10000 }).catch(() => errors.push('到达条件：手动点完成后，对话里没有写明哪条还没成立'))
  if (await p.getByRole('status', { name: '等你操作' }).count()) errors.push('到达条件：点了完成，卡片还在')
})
