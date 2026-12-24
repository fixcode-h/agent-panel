/**
 * 界面检查分片：接一家 API 的主路径——加供应商 → 确认三档 → 新对话直接能跑；以及模型选择器、「全能」配弱模型的提醒
 *
 * 用户以后主要用 API 模型，从零到能用全靠这一条：哪一步断了，用户就只剩一个跑不起来的面板。
 * 和其他分片并行跑：自己起服务端、开浏览器（见 harness.mjs）。供应商的接口在页面这头截住，不联网。
 */
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { OFFLINE, seedProviders, stubProviderCalls } from './seed/providers.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, sendNew, api }) => {
  await seedDemo(api)
  const p = await page({ width: 1440, height: 900 })
  await stubProviderCalls(p, ['deepseek-v4-pro', 'deepseek-v4-flash'])
  await p.goto(base)
  await p.getByRole('button', { name: '设置' }).first().click()
  const dialog = p.getByRole('dialog')
  await dialog.getByRole('button', { name: '模型', exact: true }).first().click()

  // 第 1 步：选厂家、填密钥。密钥填错了，接口的原话要显示出来，还停在这一步能接着改
  await dialog.getByRole('radio', { name: 'DeepSeek', exact: true }).click()
  const key = dialog.getByLabel('密钥', { exact: true }).first()
  await key.fill('sk-xxxx-bad')
  await dialog.getByRole('button', { name: '连接并读出模型' }).click()
  await check(p, '加供应商-密钥不对', ['invalid api key'])
  // 这个 400 是分片自己造的（上面填了错的密钥），不算页面的错
  const expected = errors.findIndex((e) => e.includes('api/accounts/api-models'))
  if (expected >= 0) errors.splice(expected, 1)
  await key.fill('sk-xxxx1234')
  await dialog.getByRole('button', { name: '连接并读出模型' }).click()

  // 第 2 步：三档按模型目录填好；这家没有中等的，中档写明用哪一档补
  const confirm = dialog.locator('[data-confirm-tiers]')
  await confirm.waitFor({ timeout: 8000 }).catch(() => errors.push('加供应商：读出模型以后没有让用户确认三档'))
  await check(p, '加供应商-确认三档', ['deepseek-v4-pro', 'deepseek-v4-flash', '没有中档'])
  await dialog.getByRole('button', { name: '用这三档' }).click()
  await confirm.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push('加供应商：确认三档以后没有收起'))
  await check(p, '加供应商-加好了', ['余额', '¥86.42'])
  const saved = await api.waitFor(
    () => api.call('GET', '/settings'),
    (s) => s.apis.length === 1 && s.tiers.high.model.endsWith('::deepseek-v4-pro'),
    '加供应商：供应商和三档没有存下来',
  )
  if (saved.tiers.medium.model) errors.push(`加供应商：没有中档模型时不该自己填一个（${saved.tiers.medium.model}）`)
  // 存下来的是厂家的官方地址，下面发完第一句面板会去问它要标题：换成本机的，不真的联网
  await api.call('PATCH', '/settings', { apis: saved.apis.map((a) => ({ ...a, endpoints: OFFLINE })) })
  await p.keyboard.press('Escape')

  // 新对话什么都不用选就用刚加的那家
  const model = p.getByRole('button', { name: '对话用的模型', exact: true }).first()
  await check(p, '加供应商-新对话', ['deepseek-v4-pro'])
  await p.locator('#task-prompt').fill('用刚加的模型说一句话')
  await sendNew(p, '加供应商-发第一句')
  await p.waitForURL(/#\/projects\/[^/]+\/[^/]+/, { timeout: 10000 })
  await check(p, '加供应商-第一句回复', ['DeepSeek · deepseek-v4-pro'])

  // 两家供应商：选择器按供应商分组，写着由谁跑；「全能」换成弱模型时提醒，能一下换成协调
  await seedProviders(api)
  await p.goto(base)
  await p.locator('#task-prompt').waitFor({ timeout: 10000 })
  await p.getByText('无角色', { exact: true }).first().click()
  await p.getByText('全能', { exact: true }).last().click()
  await model.click()
  await p.getByTitle('换模型').click()
  const list = p.getByRole('listbox', { name: '模型' })
  await check(p, '模型选择器-两家', ['高档 · deepseek-v4-pro', '中档 · kimi-k3', 'Kimi', '加供应商'])
  await list
    .getByRole('option', { name: /^deepseek-v4-flash/ })
    .first()
    .click()
  await p.keyboard.press('Escape')
  const hint = p.locator('[data-weak-model]')
  await hint.waitFor({ timeout: 5000 }).catch(() => errors.push('弱模型提醒：「全能」换成 flash 以后没有提醒'))
  await check(p, '弱模型提醒')
  await hint.getByRole('button', { name: '改用协调' }).click()
  await hint.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push('弱模型提醒：改用协调以后还在'))

  // 手机宽度：同一页不出现横向滚动，供应商和三档都看得到
  await p.getByRole('button', { name: '设置' }).first().click()
  await dialog.getByRole('button', { name: '模型', exact: true }).first().click()
  await dialog.locator('[data-provider="DeepSeek"]').getByRole('button', { name: '编辑 DeepSeek' }).click()
  await check(p, '模型页-展开一家', ['可用的模型', '测试连接', '从接口获取'])
  await p.setViewportSize({ width: 390, height: 844 })
  await check(p, '手机-模型页', ['可用的模型'])
  const over = await p.evaluate(() =>
    Math.max(
      ...[...document.querySelectorAll('[data-settings-dialog] .overflow-y-auto')].map(
        (e) => e.scrollWidth - e.clientWidth,
      ),
    ),
  )
  if (over > 0) errors.push(`手机-模型页：内容区横向多出 ${over}px`)
})
