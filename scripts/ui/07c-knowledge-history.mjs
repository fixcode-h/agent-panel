/**
 * 界面检查分片：「从以前的对话里找」（ADR 0118）。从项目「知识」页进去，开始找 → 停下 → 接着找 → 勾、改、记错了、还是记成教训
 * → 记下 → 教训列表里有它；看原话跳回那次对话；供应商报错时写清原因、能再看一次；别处改了页面跟上。
 * 供应商是本机的假接口，回答写在 scripts/ui/seed/history.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { modelRef } from '../../shared/providers/ref.ts'
import { startFakeApi } from '../e2e/fake-api.mjs'
import { runRealShard } from './harness.mjs'
import { addTalks, historyReply, RULES_MD, TALK_COUNT, TALK_FILES } from './seed/history.mjs'
import { patchData, seedDemo } from './seed/load.mjs'
import { stubProviderCalls } from './seed/providers.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  let project
  let panel
  await seedDemo(api, (db) => {
    project = db.projects.find((p) => p.name === '运营后台')
    panel = db.projects.find((p) => p.name === '旧官网')
    addTalks(db, project.id)
  })
  const write = (dir, rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), text)
  }
  write(project.path, 'AGENTS.md', RULES_MD)
  for (const f of TALK_FILES) write(project.path, f, '')
  // 「去改面板」只在有面板源代码项目时才给：把「旧官网」装成它
  write(panel.path, 'package.json', '{"name":"agent-panel"}')
  write(panel.path, 'shared/task.ts', '')

  // 假供应商：hold 不空时先等着（看「正在找」的样子、停下来），fail 不空时报错
  let hold = null
  let fail = ''
  const fake = await startFakeApi(async (input) => {
    await hold
    if (fail) throw new Error(fail)
    return historyReply(input)
  })
  api.onExit(fake.stop)
  const provider = { ...fake.provider, name: 'DeepSeek', models: ['deepseek-v4-pro', 'deepseek-flash'] }

  const p = await page({ width: 1440, height: 900 })
  await stubProviderCalls(p, provider.models)
  const url = `${base}#/projects/${project.id}/experience`
  const main = p.locator('[data-history-page]')
  const row = (title) => p.locator('[data-history-item]').filter({ hasText: title })
  const button = (name, exact = true) => p.getByRole('button', { name, exact })
  const onPage = (kind, why) =>
    p
      .locator(`[data-history-page="${kind}"]`)
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push(why))
  const gone = (loc, why) => loc.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push(why))
  const view = () => api.call('GET', `/projects/${project.id}/knowledge/history`)

  // 教训还空着：空状态里有入口；没接供应商时写明用的是 CLI 的账号
  await p.goto(url)
  await p.locator('[data-project-knowledge]').waitFor({ timeout: 10000 })
  await check(p, '知识页-教训空着', ['从以前的对话里找'])
  // 有没保存的修改时不跳走，跳走就丢了
  const saveFirst = async (what) => {
    const tip = p.getByText('有没保存的修改，先保存再找').last()
    await tip.waitFor({ timeout: 5000 }).catch(() => errors.push(`${what}没保存时，点「从以前的对话里找」没有拦住`))
    await tip.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {})
  }
  await button('加一条').click()
  await button('从以前的对话里找').first().click()
  await saveFirst('教训')
  await button('撤销').click()
  // 另一个页签里写到一半的经验也算
  await p.getByRole('tab', { name: '经验' }).click()
  await button('加一条').click()
  await p.getByPlaceholder('例如：表格相关的代码和配置在哪').fill('入口在哪')
  await button('从以前的对话里找').first().click()
  await saveFirst('经验')
  await button('取消').click()
  await p.getByRole('tab', { name: '教训' }).click()
  // 项目设置里也有入口：没改过的不拦，点了关掉设置、打开那一页
  await button('在项目设置里打开').click()
  const inSettings = p.getByRole('dialog')
  // 说明文件的草稿不在项目那份草稿里，一样会丢
  await inSettings.getByRole('button', { name: '项目说明' }).click()
  const doc = inSettings.locator('textarea').first()
  const before = await doc.inputValue()
  await doc.fill(`${before}\n- 新的一条\n`)
  await inSettings.getByRole('button', { name: '知识' }).click()
  await inSettings.getByRole('button', { name: '从以前的对话里找' }).click()
  await saveFirst('说明文件')
  await inSettings.getByRole('button', { name: '项目说明' }).click()
  await doc.fill(before)
  await inSettings.getByRole('button', { name: '知识' }).click()
  await inSettings.getByRole('button', { name: '从以前的对话里找' }).click()
  await onPage('start', '项目设置里点了入口，没有打开那一页')
  await gone(inSettings, '项目设置里点了入口，设置没有关掉')
  await p.goBack()
  await p.locator('[data-project-knowledge]').waitFor({ timeout: 5000 })
  await button('从以前的对话里找').first().click()
  await onPage('start', '从以前的对话里找：点了入口没有打开那一页')
  await check(p, '找之前-用账号', [`看最近 ${TALK_COUNT} 个对话`, '登录的账号'])
  await api.call('PATCH', '/settings', {
    apis: [provider],
    tiers: {
      high: { model: modelRef(provider.id, 'deepseek-v4-pro') },
      medium: { model: modelRef(provider.id, 'deepseek-v4-pro') },
      low: { model: modelRef(provider.id, 'deepseek-flash') },
    },
  })
  await p
    .getByText('DeepSeek · deepseek-flash')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('从以前的对话里找：换了模型，页面上写的还是原来那个'))
  await check(p, '找之前-用便宜模型', ['大约花 ¥'])

  // 开始找，先卡住：进度、停下来
  let go
  hold = new Promise((ok) => (go = ok))
  await button('开始找').click()
  await onPage('running', '从以前的对话里找：点「开始找」没有开始')
  await check(p, '正在找', ['已经找到 0 处', `0 / ${TALK_COUNT}`])
  await button('停止找').click()
  await onPage('start', '从以前的对话里找：停下来以后还停在「正在找」')
  await check(p, '停下来了', ['开始找'])
  go()
  hold = null

  // 第一次就报错：不说「没有找到」，写清原因，能再看一次、换个模型
  fail = '密钥不对 FAKE'
  await button('开始找').click()
  await p.getByText('密钥不对 FAKE').first().waitFor({ timeout: 15000 })
  await onPage('start', '从以前的对话里找：一个都没看成时，应该停在开始页')
  await check(p, '第一次就报错', ['上次没做成', '再看一次', '换个模型'])
  if (await p.getByText('没有找到你纠正').count()) errors.push('一个都没看成，却写着没有找到')
  fail = ''

  await button('再看一次').click()
  await row('请求失败必须提示用户').waitFor({ timeout: 15000 })
  await check(p, '找到了-分组', [
    '可以记成教训',
    '可以记成经验',
    '技能或说明里已经写了',
    '是面板或工具的问题',
    '只管那一次的 1 处',
    '你说过 2 次',
    '所有点了按钮才发的请求都算',
  ])
  if (await row('接口请求失败要弹出原因').count()) errors.push('从以前的对话里找：同一件事说了两次，没有合成一条')
  if (await row('弹窗的保存按钮放右下角').count()) errors.push('从以前的对话里找：一组超过 4 条时后面的没有折起来')
  // 折着的里有勾上的：点「记下」先展开给人看，不直接记
  await check(p, '有折着的', ['还有 4 处，其中 1 处已勾上'])
  await button(/^记下选中的/).click()
  await p
    .getByText('条没看过，已经展开')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('折着没看过的，点「记下」没有提醒'))
  await row('弹窗的保存按钮放右下角')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('折着没看过的，点「记下」没有展开'))
  if ((await view()).items.some((i) => i.state === 'recorded')) errors.push('折着没看过的，点「记下」直接记了')
  const box = (title) => row(title).getByRole('checkbox')
  const checked = async (title, want) => {
    if ((await box(title).isChecked()) !== want)
      errors.push(`从以前的对话里找：「${title}」默认应该${want ? '勾上' : '不勾'}`)
  }
  await checked('请求失败必须提示用户', true)
  await checked('弹窗的保存按钮放右下角', false)
  await checked('导出的文件名带上日期', true)
  await checked('跑测试只跑改到的那个文件', false)
  await checked('跑测试要跑全量', true)
  await checked('退款审核页「通过」在右', false)
  await check(p, '找到了-全部展开', [
    '两句相反，默认不选',
    'AGENTS.md里写的正好相反',
    '跑 pnpm lint 前提醒',
    '只管这一处',
  ])

  // 点标题也能去掉勾
  await row('提交前先跑 pnpm lint').getByText('提交前先跑 pnpm lint', { exact: true }).click()
  await checked('提交前先跑 pnpm lint', false)

  // 看原话：列出每一次，点了跳回那次对话
  await row('请求失败必须提示用户').getByRole('button', { name: '你说过 2 次' }).click()
  await row('请求失败必须提示用户').getByText('怎么又是失败了没提示').click()
  await p.waitForURL(/history-2\/history-2-u0/, { timeout: 5000 }).catch(() => errors.push('看原话：没有跳到那次对话'))
  await check(p, '看原话-那次对话', ['怎么又是失败了没提示'])
  await p.goBack()
  await onPage('list', '看原话：返回后没有回到列表')
  // 展开过的还展开着，去掉的勾还去掉着
  await checked('提交前先跑 pnpm lint', false)

  // 改一条：标题空着不让存，存完行里跟着变
  await row('金额按分存').getByRole('button', { name: '改', exact: true }).click()
  const dialog = p.getByRole('dialog')
  await dialog.waitFor({ timeout: 5000 })
  await check(p, '改一条')
  const title = dialog.getByRole('textbox').first()
  await title.fill('')
  if (await dialog.getByRole('button', { name: '保存', exact: true }).isEnabled())
    errors.push('改一条：标题空着也能保存')
  await title.fill('金额存分、显示成两位小数')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await gone(dialog, '改一条：保存后弹窗没有关')
  await row('金额存分、显示成两位小数').waitFor({ timeout: 5000 })

  // 记错了 → 折到最后、能恢复；已经写着的也可以还是记下来
  await row('退款审核页「通过」在右').getByRole('button', { name: '记错了' }).click()
  await button('你说记错了的 1 处', false).click()
  await check(p, '记错了')
  await row('退款审核页「通过」在右').getByRole('button', { name: '恢复' }).click()
  await row('退款审核页「通过」在右').getByRole('checkbox').waitFor({ timeout: 5000 })
  await row('表格列宽用百分比').getByRole('button', { name: '看原话' }).click()
  await check(p, '已经写了-看原话', ['AGENTS.md里写的是'])
  await row('表格列宽用百分比').getByRole('button', { name: '还是记成教训' }).click()
  await row('表格列宽用百分比').getByRole('checkbox').waitFor({ timeout: 5000 })

  // 别处改了（另一个标签页、另一台电脑）：页面跟上
  const lint = (await view()).items.find((i) => i.title === '提交前先跑 pnpm lint')
  await api.call('PATCH', `/projects/${project.id}/knowledge/history/items/${lint.id}`, { title: '提交前跑一遍 lint' })
  await row('提交前跑一遍 lint')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('从以前的对话里找：别处改了一条，页面没有跟上'))

  // 记下勾上的：勾着的都没了，没勾的还在；教训列表里真的有，经验也有
  const n = (await main.getByRole('checkbox', { checked: true }).count()) || 0
  await button(`记下选中的 ${n} 条`).click()
  await p.getByText(`记下了 ${n} 条`).first().waitFor({ timeout: 10000 })
  await check(p, '记下了', [`已经记下 ${n} 条`, '弹窗的保存按钮放右下角'])
  if (await row('请求失败必须提示用户').count()) errors.push('记下以后，那一条还留在可以勾的里面')
  if (await button(/^记下选中的/).isEnabled()) errors.push('记下以后，一条都没勾时按钮还能点')
  await p.getByRole('button', { name: '知识', exact: true }).last().click()
  await p.locator('[data-project-knowledge]').waitFor({ timeout: 5000 })
  await check(p, '教训列表里有了', ['请求失败必须提示用户', '金额存分、显示成两位小数', '跑 pnpm test 前'])
  if (await p.getByText('可能过期').count()) errors.push('教训列表：刚记下的就标了「可能过期」')
  await p.locator('[data-project-knowledge]').getByRole('tab', { name: '经验' }).click()
  await check(p, '经验里有了', ['本地接口服务用 pnpm mock:api 起'])

  // 又说了新的、这次供应商报错：写清原因，能再看一次
  await patchData(api, (db) => {
    const t = db.tasks.find((x) => x.id === 'history-1')
    t.messages.push({
      id: 'history-1-new',
      role: 'user',
      at: new Date().toISOString(),
      text: '列宽别写死像素，说过了用百分比',
      tools: [],
    })
  })
  fail = '余额不足 FAKE'
  await button('从以前的对话里找').first().click()
  await button('再往前找 1 个', false).click()
  await p.getByText('余额不足 FAKE').first().waitFor({ timeout: 10000 })
  await check(p, '供应商报错', ['看了 0 / 1 个就停了'])
  fail = ''
  await button('再看一次', false).click()
  await gone(p.getByText('余额不足 FAKE'), '再看一次：看成了以后，报错还留着')
  await check(p, '再看一次-看成了')

  // 面板的毛病带到面板项目的新对话里
  await button('去改面板').click()
  await check(p, '去改面板', ['旧官网'])
  const draft = await p.locator('#task-prompt').innerText()
  if (!draft.includes('点过允许的命令又弹授权'))
    errors.push(`去改面板：输入框里没有带上那个问题（${draft.slice(0, 80)}）`)

  // 设置 →「知识」管的是所有项目：全局教训空着时的入口先选项目，选了就关掉设置、打开那一页
  await patchData(api, (db) => void (db.globalLessons = []))
  await p.goto(url)
  await p.getByRole('button', { name: '设置', exact: true }).first().click()
  const settings = p.getByRole('dialog')
  await settings.getByRole('button', { name: '知识', exact: true }).click()
  await settings.getByRole('button', { name: '从以前的对话里找' }).click()
  await check(p, '设置里的入口-选项目', ['运营后台', '旧官网'])
  await p.getByRole('menuitem', { name: '运营后台' }).click()
  await onPage('list', '设置里选了项目，没有打开那一页')
  await gone(settings, '设置里选了项目，设置弹窗没有关掉')

  // 深色；手机宽度不横向滚动
  await p.goto(`${url}/history`)
  await onPage('list', '刷新以后没有打开这一页')
  await p.evaluate(() => document.documentElement.classList.add('dark'))
  await check(p, '深色-从以前的对话里找')
  await p.setViewportSize({ width: 390, height: 844 })
  await check(p, '手机-从以前的对话里找', ['可以记成教训'])
  // 页头有两个按钮时也不把标题挤成一个字一行；「知识」页也一样
  const wide = async (why) => {
    const box = await p.locator('main h1').first().boundingBox()
    if (!box || box.width < 200) errors.push(`${why}：手机宽度下标题被按钮挤窄了（${Math.round(box?.width ?? 0)}px）`)
  }
  await patchData(api, (db) => {
    const t = db.tasks.find((x) => x.id === 'history-2')
    const text = '审核页打开太慢了，先别一次把附件全拉下来'
    t.messages.push({ id: 'history-2-new', role: 'user', at: new Date().toISOString(), text, tools: [] })
  })
  await p.reload()
  await button('再往前找 1 个', false).waitFor({ timeout: 10000 })
  await wide('从以前的对话里找')
  await check(p, '手机-还有没看的')
  await p.goto(url)
  await p.locator('[data-project-knowledge]').waitFor({ timeout: 10000 })
  await wide('知识页')
  await check(p, '手机-知识页', ['从以前的对话里找'])
})
