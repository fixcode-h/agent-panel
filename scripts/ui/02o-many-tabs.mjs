/**
 * 界面检查分片：同时开很多个对话标签页（ADR 0063）。
 * 浏览器对同一地址最多 6 条 HTTP/1.1 连接、所有标签页共用，以前每个对话页占两条常驻的，开到第三个整个面板就卡死。
 * ① 开 7 个对话标签页，每开一个接口都马上有回应；后台的让出连接，常驻连接总数不顶满；
 * ② 前台那个对话还在实时更新；
 * ③ 让出了连接的标签页切回前台，自己补上断开期间的变化。
 * 无头浏览器里后台标签页的 document.hidden 一直是 false，由脚本照真浏览器的样子改
 */

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { CART_CONVERSATION } from './task-page.mjs'

const TABS = 7
/** 接口多久没回应算卡住：正常几十毫秒，卡死时是一直不回 */
const STUCK_MS = 5000
/** 普通请求要用的连接：常驻的最多占到 5 条 */
const MAX_STREAMS = 5

/** 页面脚本运行之前装好：能由脚本切前后台，并记下开过的常驻连接 */
function fakeTab() {
  let hidden = false
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') })
  window.__setHidden = (v) => {
    hidden = v
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const Native = window.EventSource
  window.__streams = []
  window.EventSource = class extends Native {
    constructor(...a) {
      super(...a)
      window.__streams.push(this)
    }
  }
}

const setHidden = (p, v) => p.evaluate((x) => window.__setHidden(x), v)
const streams = (p) => p.evaluate(() => window.__streams.filter((x) => x.readyState !== 2).length)
/** 在这个标签页里调一次接口，返回毫秒数；卡住了返回 null */
const ping = (p) =>
  p.evaluate(async (ms) => {
    const at = performance.now()
    const r = await fetch('/api/settings', { cache: 'no-store', signal: AbortSignal.timeout(ms) }).catch(() => null)
    return r?.ok ? Math.round(performance.now() - at) : null
  }, STUCK_MS)

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { base, check, errors } = api
  const real = api.api
  const seeded = (await real.call('GET', '/tasks')).filter((x) => x.projectId && !x.archived)
  const cart = seeded.find((x) => x.title.startsWith(CART_CONVERSATION))
  /** 要往里发消息的两个用新建的：预置的那些有的停在等确认、有的是工作流，发一句不一定马上答 */
  const fresh = async (prompt) => {
    const t = await real.call('POST', '/tasks', {
      projectId: cart.projectId,
      mode: 'agent',
      agentId: cart.agentId,
      prompt,
    })
    return real.waitDone(t.id)
  }
  const back = await fresh('放到后台的对话')
  const shown = await fresh('留在前台的对话')
  // 中间几个标签页开预置的对话，不够就轮着开（同一个对话开两个标签页也要能用）
  const openOf = (i) => (i ? (i === TABS - 1 ? shown : seeded[i % seeded.length]) : back)
  const first = await api.page({ width: 1280, height: 860 })
  // 同一个浏览器上下文里的标签页才共用那 6 条连接
  const ctx = first.context()
  await ctx.addInitScript(fakeTab)
  const tabs = []
  for (let i = 0; i < TABS; i++) {
    if (i) await setHidden(tabs[i - 1], true)
    const p = i ? await ctx.newPage() : first
    tabs.push(p)
    const t = openOf(i)
    await p
      .goto(`${base}#/projects/${encodeURIComponent(t.projectId)}/${encodeURIComponent(t.id)}`, { timeout: 15000 })
      .catch(() => errors.push(`多标签页：第 ${i + 1} 个打不开`))
    await p
      .locator('#follow-up')
      .waitFor({ timeout: 15000 })
      .catch(() => errors.push(`多标签页：第 ${i + 1} 个没有画出对话`))
    // 已经卡死了就别往下走：后面每一步都要等到超时，一片跑六七分钟
    if ((await ping(p)) === null) throw new Error(`多标签页：开到第 ${i + 1} 个，接口 ${STUCK_MS / 1000} 秒没有回应`)
  }
  if ((await ping(tabs[0])) === null) errors.push('多标签页：开满以后，第 1 个标签页的接口没有回应')
  const open = await Promise.all(tabs.map(streams))
  const total = open.reduce((a, b) => a + b, 0)
  if (total > MAX_STREAMS)
    errors.push(`多标签页：常驻连接占了 ${total} 条（每页 ${open.join('、')}），普通请求没有余量`)
  if (open.at(-1) !== 1) errors.push(`多标签页：前台那个应当正好占一条常驻连接，实际 ${open.at(-1)} 条`)
  if (open[0]) errors.push('多标签页：开满以后，后台的第 1 个标签页没有让出连接')

  /** 经接口（相当于在别处）给一个对话发一句，回复是页面上原来没有的一段字 */
  const say = async (task, reply) => {
    const file = path.join(real.tmp, `many-tabs-${Date.now()}.md`)
    writeFileSync(file, reply)
    await real.call('POST', `/tasks/${task.id}/messages`, { text: `说一句 REPLY_FILE(${file})` })
  }
  const shows = (p, text, why, timeout = 60000) =>
    p
      .getByText(text)
      .first()
      .waitFor({ timeout })
      .catch(() => errors.push(why))

  const front = tabs.at(-1)
  await say(shown, '前台这个对话收到了')
  await shows(front, '前台这个对话收到了', '多标签页：开满以后，前台的对话不再实时更新')
  await check(front, '多标签页-前台实时更新')

  // 后台那个：断开期间有了新回复，切回前台要自己补上
  await say(back, '后台这个对话也有了回复')
  const answered = await real.waitDone(back.id)
  if (!answered.messages.some((m) => m.text.includes('后台这个对话也有了回复')))
    errors.push('多标签页：后台那个对话没有答出来（前置没成立）')
  if (await tabs[0].getByText('后台这个对话也有了回复').count())
    errors.push('多标签页：让出连接的标签页不该收到推送（这一步没测到补取）')
  await setHidden(front, true)
  await setHidden(tabs[0], false)
  await shows(tabs[0], '后台这个对话也有了回复', '多标签页：切回前台的标签页没有补上断开期间的回复', 15000)
  if ((await streams(tabs[0])) !== 1) errors.push('多标签页：切回前台后没有重新连上')
  await check(tabs[0], '多标签页-切回来补上')
})
