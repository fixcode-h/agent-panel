/**
 * 界面检查分片：小工具「远程桌面（frp）」连真服务端
 *
 * 拦住用户 2026-12-22 报的两件事（以前只在演示后端上点过，真服务端上没人点过这一页）：
 * - 本机 frpc 的「启动 / 部署客户端」不看面板有没有记下部署过：没部署也能点（远端没装 frpc 自己重连）
 * - 「云服务器」那一段不靠部署记录决定显示什么：填了服务器就去查，查不到时显示「查不到」和原因，
 *   不再一律显示「没部署 / 部署到服务器」；查不到不算接口错误，页面不弹重复的报错
 * - 阿里云卡片：CLI 没登录时先引导去「账号授权」，AccessKey 只是折叠的备用（登录了就不显示）
 * 服务器用本机一个没人听的端口：SSH 马上被拒，不出网。不点「启动」：那会去 GitHub 下载 frpc
 */
import { runRealShard } from './harness.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle }) => {
  const p = await page({ width: 1680, height: 1050 })
  await p.goto(base + '#/tools/frp')
  await p.locator('[data-frp-tool]').waitFor({ timeout: 20000 })
  await settle(p)

  const status = p.locator('[data-frp-status]')
  const frps = p.locator('[data-frp-frps]')
  const server = p.locator('[data-frp-server]')
  const startBtn = status.locator('[data-frp-client]')

  // 没填服务器：本机按钮因参数不全不能点，frps 卡片提示先填地址
  if (!(await startBtn.isDisabled())) errors.push('frp：没填服务器时本机启动按钮应该不能点')
  await check(p, 'frp-没填服务器', ['先在「云服务器」里填好服务器地址'])

  // 阿里云没登录 CLI：先引导去账号授权登录，AccessKey 收在折叠条里当备用（用户 2026-12-22）
  const ali = p.locator('[data-frp-aliyun]')
  if (await ali.count()) {
    if (!(await ali.getByRole('button', { name: '去账号授权登录阿里云' }).isVisible()))
      errors.push('frp：没登录阿里云 CLI 时没有「去账号授权登录阿里云」')
    if (await ali.getByRole('textbox', { name: 'AccessKey Secret' }).count())
      errors.push('frp：没填过 AccessKey 时不该直接摊开 AccessKey 输入框')
    await ali.locator('[data-frp-aliyun-ak]').click()
    await ali
      .getByRole('textbox', { name: 'AccessKey Secret' })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('frp：点「或者填 AccessKey」没展开输入框'))
    await check(p, 'frp-阿里云先引导登录CLI')
  } else errors.push('frp：默认的阿里云服务器没显示安全组卡片')

  // 填服务器（本机没人听的端口）、保存：没部署过，本机按钮照样能点
  await server.getByRole('radio', { name: '其他 Linux 服务器' }).click()
  await server.getByRole('textbox', { name: '公网 IP 或域名' }).fill('127.0.0.1')
  await server.getByRole('textbox', { name: 'SSH 端口' }).fill('1')
  await p.locator('[data-unsaved-bar]').getByRole('button', { name: '保存' }).click()
  await p.locator('[data-unsaved-bar]').waitFor({ state: 'detached' })
  // 保存请求回来之前按钮因为「正在保存」短暂禁用，等它回来再判
  await status
    .locator('[data-frp-client]:enabled')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('frp：没部署过时本机「启动 / 部署客户端」被禁用了（应当能点）'))
  if ((await startBtn.getAttribute('title'))?.includes('部署')) errors.push('frp：启动按钮还提示要先部署')
  await check(p, 'frp-没部署也能启动本机', ['输入服务器密码后点刷新'])

  // 输入密码点刷新：SSH 被拒，卡片显示「查不到」和原因，不显示「没部署」
  await server.getByRole('textbox', { name: '服务器 SSH 密码' }).fill('your-password')
  await frps.getByRole('button', { name: '刷新 frps 状态' }).click()
  await frps
    .locator('[data-frps-state="查不到"]')
    .waitFor({ timeout: 20000 })
    .catch(() => errors.push('frp：SSH 连不上时 frps 卡片没有显示「查不到」'))
  if (await frps.locator('[data-frps-state="没部署"]').count()) errors.push('frp：查不到时误显示成「没部署」')
  if (await frps.locator('[data-frp-deploy]').count()) errors.push('frp：查不到 frps 时不该给「部署到服务器」按钮')
  if (await p.locator('[data-frp-frps-missing]').count()) errors.push('frp：查不到时不该提示服务器上没有 frps')
  if (await p.locator('[data-sonner-toast][data-type="error"]').count())
    errors.push('frp：查不到 frps 时还弹了一条报错提示')
  // 原因写在链路下面那一条里，不用去别处找
  if (!(await p.locator('[data-frps-error]').innerText()).trim()) errors.push('frp：查不到 frps 时没写原因')
  await check(p, 'frp-查不到frps')

  // 链路和操作：要连的地址、复制、日志切换、连通测试、加映射再撤销
  if ((await p.locator('[data-frp-address]').innerText()) !== '127.0.0.1:33890') errors.push('frp：要连的地址不对')
  await p.locator('[data-frp-peer]').getByRole('button', { name: '复制地址' }).click()
  await p.locator('[data-frp-logs]').getByRole('radio', { name: '服务器 frps' }).click()
  await p.locator('[data-frp-logs="frps"]').waitFor()
  await p.locator('[data-frp-check]').getByRole('button', { name: '连通测试' }).click()
  await p.locator('[data-frp-check] [data-tool-steps]').waitFor({ timeout: 20000 })
  const maps = p.locator('[data-frp-mapping]')
  const n = await maps.count()
  await p.getByRole('button', { name: '加一条' }).click()
  await maps.nth(n).getByRole('textbox', { name: '名称' }).fill('开发站')
  await check(p, 'frp-加映射没保存')
  await p.locator('[data-unsaved-bar]').getByRole('button', { name: '撤销' }).click()
  await p.locator('[data-unsaved-bar]').waitFor({ state: 'detached' })
  if ((await maps.count()) !== n) errors.push('frp：撤销后加的映射还在')
})
