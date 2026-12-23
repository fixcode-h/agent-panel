// 后台作业注册表（server/jobs/registry.ts，ADR 0075）：进度、日志按行号增量取、取消后记成已取消、清除已结束的
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cancelJob,
  clearEnded,
  followJob,
  jobLog,
  listJobs,
  onJobs,
  runningJobs,
  startJob,
  stopJobsForRestart,
} from './registry.ts'

test('作业从开始到取消：日志增量取，取消调回调并记成已取消，推送合并成一次整份，清除只清结束的', async () => {
  const pushed: number[] = []
  const off = onJobs((l) => pushed.push(l.length))
  let stopped = false
  const a = startJob({
    source: 'ue',
    projectId: 'p1',
    kind: 'build',
    title: '编译',
    cancel: () => void (stopped = true),
  })
  const b = startJob({ source: 'panel', kind: 'download', title: '下载' })
  a.log('第一行\n第二行\n')
  a.progress({ phase: '编译 C++', done: 1, total: 4 })
  assert.deepEqual(jobLog(a.id)?.lines, ['第一行', '第二行'])
  a.log('第三行')
  assert.deepEqual(jobLog(a.id, 2), { lines: ['第三行'], next: 3 })
  assert.equal((await cancelJob(b.id)).info, '这条作业不能取消')
  assert.deepEqual(await cancelJob(a.id), { ok: true, info: '' })
  assert.ok(stopped && a.canceled)
  a.end(false, '被取消')
  b.end(true)
  assert.equal(listJobs({ projectId: 'p1' })[0].status, 'canceled')
  assert.equal((await cancelJob(a.id)).info, '这条作业已经结束了')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(pushed.length, 1, '200 毫秒内的变化合并成一次推送')
  const c = startJob({ source: 'panel', kind: 'scan', title: '扫描' })
  clearEnded()
  assert.deepEqual(
    listJobs().map((j) => j.id),
    [c.id],
  )
  c.end(true)
  off()
})

test('followJob：已有状态对象的作业照 read() 同步阶段（换阶段记一行日志），失败把原因放 info', async () => {
  const st = { step: '下载 a.bin', done: 1, total: 4 }
  let fail!: (e: Error) => void
  const h = followJob(
    { source: 'panel', kind: 'speech', title: '下载模型' },
    new Promise((_, rej) => (fail = rej)),
    () => ({ phase: st.step, done: st.done, total: st.total }),
  )
  st.step = '解压'
  fail(new Error('磁盘满了'))
  await new Promise((r) => setTimeout(r, 10))
  const j = listJobs().find((x) => x.id === h.id)!
  assert.deepEqual([j.status, j.phase, j.info], ['failed', '解压', '磁盘满了'])
  assert.deepEqual(jobLog(h.id)?.lines, ['下载 a.bin', '解压', '磁盘满了'])
})

test('停不下来的步骤：撤掉取消、写明原因，换回来又能取消；自己页面上取消的也记成已取消', async () => {
  let stopped = 0
  const h = startJob({ source: 'panel', tool: 'frp', kind: 'install', title: '装驱动', cancel: () => void stopped++ })
  const job = () => listJobs().find((x) => x.id === h.id)!
  assert.equal(job().tool, 'frp')
  h.cancelable(undefined, '正在装驱动')
  assert.deepEqual([job().cancelable, job().noCancel], [false, '正在装驱动'])
  assert.equal((await cancelJob(h.id)).info, '现在不能取消：正在装驱动')
  // 停的时候出错：说清楚原因，还算在跑，「取消」还能再点
  h.cancelable(async () => Promise.reject(new Error('结束不了进程')))
  assert.deepEqual(await cancelJob(h.id), { ok: false, info: '没能取消，可以再试一次：结束不了进程' })
  assert.deepEqual([job().status, job().cancelable, h.canceled], ['running', true, false])
  h.cancelable(() => void stopped++)
  assert.deepEqual([job().cancelable, job().noCancel], [true, undefined])
  h.end('canceled', '已取消')
  assert.deepEqual([job().status, job().info, stopped], ['canceled', '已取消', 0])
})

test('面板要重启：能停的叫停并等它收完尾，自己会接着做的走 beforeRestart；停不下来的、收尾太久的不等', async () => {
  const order: string[] = []
  const slow = startJob({
    source: 'panel',
    kind: 'deploy',
    title: '部署',
    cancel: async () => {
      await new Promise((r) => setTimeout(r, 50))
      order.push('断开服务器')
      slow.end(false, '已取消')
    },
  })
  const resume = startJob({
    source: 'panel',
    kind: 'download',
    title: '下载',
    cancel: () => void order.push('当成取消'),
    beforeRestart: () => {
      order.push('放回队里')
      resume.end('canceled')
    },
  })
  const stuck = startJob({ source: 'ue', kind: 'build', title: '编译' })
  await stopJobsForRestart()
  const status = (id: string) => listJobs().find((x) => x.id === id)!.status
  assert.deepEqual(order, ['放回队里', '断开服务器'])
  assert.deepEqual(
    [slow, resume, stuck].map((h) => status(h.id)),
    ['canceled', 'canceled', 'running'],
  )
  assert.deepEqual(
    runningJobs().map((j) => j.title),
    ['编译'],
  )
  stuck.end(true)

  const never = startJob({ source: 'ue', kind: 'scan', title: '扫描', cancel: () => {} })
  const at = Date.now()
  await stopJobsForRestart(100)
  assert.ok(Date.now() - at < 2000)
  never.end(true)
})
