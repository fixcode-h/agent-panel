/**
 * 界面检查分片：Bug 报告的「Agent 亲手验证」「还没验到」（ADR 0092）。
 * ① 修复这一版记了测试脚本改前失败、改后通过的自证，影响面都验了：确认按钮写「确认修复，验证也算通过」，
 *    正文有「Agent 亲手验证」一节（环境、手段、报告结论），点确认后报告变成「验证和修复一起通过」；
 * ② 只有构造故障的自证：正文有「还没验到」（没走过的几跳、出错条件是构造的），确认按钮照旧「确认修复，开始验证」。
 * 连真实服务端跑（预置数据由 seed/load.mjs 装进去），不依赖别的分片
 */

import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { childView, openCartTask, taskPageHelpers } from './task-page.mjs'

/** 往演示数据里放一份修复报告；scripted 为真时带脚本自证闭环 */
async function seed(p, scripted) {
  await p.evaluate(
    ([k, scripted]) => {
      const db = JSON.parse(localStorage.getItem(k))
      const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
      const kid = db.tasks.find((x) => x.parentTaskId === parent.id && x.title.includes('修侧栏时间显示'))
      Object.assign(kid, { resolved: false, status: 'done', working: false, bug: { kind: 'report' }, requests: [] })
      const at = new Date().toISOString()
      const base = {
        at,
        symptom: '购物车角标在删除最后一件商品后仍显示 1',
        rootCause: '`web/src/cart/store.ts:52` 删除最后一件时提前 return，没有通知订阅者',
        confirmed: true,
        fix: '去掉提前 return，统一在末尾派发 change',
        files: ['web/src/cart/store.ts'],
        verify: '脚本改前失败、改后通过',
        level: 'quick',
        attribution: { category: 'recent', change: 'a1b2c3d', how: 'blame', confidence: 'high' },
        stack: [
          { id: 'S1', role: 'entry', file: 'web/src/cart/CartPage.tsx', line: 88, fn: 'CartPage.onDelete' },
          { id: 'S2', parent: 'S1', file: 'web/src/cart/store.ts', line: 48, fn: 'remove(id)' },
          {
            id: 'S3',
            parent: 'S2',
            role: 'fault',
            file: 'web/src/cart/store.ts',
            line: 52,
            fn: 'if (left === 0) return',
          },
        ],
        impact: [{ area: '购物车角标', effect: '删最后一件后归零', verify: '脚本' }],
        quotes: [
          { id: 'Q1', kind: 'run', text: '{"succeeded":false,"name":"删最后一件角标归零"}' },
          { id: 'Q2', kind: 'run', text: '{"succeeded":true,"name":"删最后一件角标归零"}' },
          { id: 'Q3', kind: 'run', text: 'left=0 listeners=0' },
        ],
        selfChecks: scripted
          ? [
              {
                id: 'V1',
                proves: '改前删最后一件角标停在 1',
                env: { kind: 'pie', map: 'L_Shop' },
                method: 'script',
                when: 'before',
                refs: ['Q1'],
                areas: ['购物车角标'],
                verdict: 'red',
                tools: ['ue_gametest'],
                scenario: { name: '删最后一件角标归零', succeeded: false, outcome: 'failed', run: 'gt-7' },
              },
              {
                id: 'V2',
                proves: '改后角标归零',
                env: { kind: 'pie', map: 'L_Shop' },
                method: 'script',
                when: 'after',
                refs: ['Q2'],
                verdict: 'green',
                tools: ['ue_gametest'],
                scenario: { name: '删最后一件角标归零', succeeded: true, outcome: 'passed', run: 'gt-8' },
              },
            ]
          : [
              {
                id: 'V1',
                proves: '删最后一件时没通知订阅者',
                env: { kind: 'editor' },
                method: 'inject',
                hops: ['S3'],
                refs: ['Q3'],
                actual: 'left=0 listeners=0',
                verdict: 'red',
                tools: ['ue_lua'],
              },
            ],
        answers: [],
        notes: [],
        overall: '',
        before: [],
      }
      kid.bug.diagnoses = [
        { ...base, phase: 'plan', version: 1, rev: 1, status: 'approved' },
        {
          ...base,
          phase: 'fix',
          version: 2,
          rev: 1,
          status: 'pending',
          changes: [{ file: 'web/src/cart/store.ts', what: '去掉提前 return', why: '删最后一件也要通知订阅者' }],
        },
      ]
      localStorage.setItem(`task-child:${parent.id}`, kid.id)
      localStorage.removeItem(`task-run:${parent.id}`)
      localStorage.setItem(k, JSON.stringify(db))
    },
    ['agent-panel-demo-v3', scripted],
  )
  await p.reload()
}

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { check, errors, settle } = api
  const p = await openCartTask(api)
  const { backToTask } = taskPageHelpers(p, api)
  const dlg = p.getByRole('dialog')

  /** 打开报告弹窗，等到某个按钮出现 */
  async function openReport(name) {
    await backToTask()
    let btn = dlg.getByRole('button', { name })
    if (
      await btn.waitFor({ timeout: 10000 }).then(
        () => true,
        () => false,
      )
    )
      return btn
    const open = childView(p).locator('.proc-list').getByRole('button', { name: '查看报告' })
    if (await open.count()) await open.last().click()
    btn = dlg.getByRole('button', { name })
    await btn.waitFor({ timeout: 10000 }).catch(() => errors.push(`自证：弹窗里没有「${name}」`))
    return btn
  }

  // ① 脚本闭环：验证合进修复确认
  await seed(p, true)
  const merge = await openReport('确认修复，验证也算通过')
  await settle(p)
  for (const text of ['Agent 亲手验证', '测试脚本', '改前如期失败', '改后通过', 'succeeded=true', '影响面也都验了'])
    if (!(await dlg.getByText(text, { exact: false }).count())) errors.push(`自证：没有显示「${text}」`)
  await dlg
    .locator('h2', { hasText: 'Agent 亲手验证' })
    .scrollIntoViewIfNeeded()
    .catch(() => {})
  await check(p, '诊断报告-修复-亲手验证', ['Agent 亲手验证', '确认修复，验证也算通过'])
  await merge.click()
  await settle(p)
  const merged = p.getByText('测试脚本改前失败、改后通过，验证一起通过', { exact: false }).first()
  await merged
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('自证：确认后对话里没有「测试脚本改前失败、改后通过，验证一起通过」'))

  // ② 只有构造故障：列出还没验到的，确认后照旧要验证
  await p.keyboard.press('Escape')
  await seed(p, false)
  await openReport('确认修复，开始验证')
  await settle(p)
  for (const text of ['还没验到', '构造故障', 'S1', '出错条件是构造出来的', '购物车角标'])
    if (!(await dlg.getByText(text, { exact: false }).count())) errors.push(`缺口：没有显示「${text}」`)
  await dlg
    .locator('h2', { hasText: '还没验到' })
    .evaluate((el) => el.scrollIntoView({ block: 'start' }))
    .catch(() => {})
  await check(p, '诊断报告-修复-还没验到', ['还没验到', '确认修复，开始验证'])
})
