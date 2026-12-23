import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { PageSignal } from '../page-events.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-push-'))
process.env.AGENT_PANEL_DATA = data
const { overviewPusher } = await import('./overview-push.ts')
after(() => rm(data, { recursive: true, force: true }))

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('合并推送：同一时间只算一份、过时的不发；一直在变也会隔几份发一次；失败了之后照常推', async () => {
  let now = 0
  let making = 0
  let made = 0
  let broken = false
  const got: number[] = []
  const push = overviewPusher({
    scope: 'test',
    // 开头取的值、过一会儿才算完：和查命令行一样
    make: async () => {
      const mark = String(now)
      assert.equal(++making, 1)
      made++
      await wait(30)
      making--
      if (broken) throw new Error('坏了')
      return { type: 'focus', mark } satisfies PageSignal
    },
    soonMs: 0,
    slowMs: 40,
    send: (s) => got.push(Number((s as { mark: string }).mark)),
  })
  now = 1
  push()
  now = 2
  push()
  push(false)
  await wait(150)
  assert.deepEqual(got, [2])
  assert.equal(made, 2)

  // 每 10 毫秒变一次，算一份要 30：不能等到停下来才发
  for (let i = 0; i < 30; i++) {
    now++
    push()
    await wait(10)
  }
  assert.ok(got.length >= 2, `一直在变时只发出 ${got.length - 1} 份`)
  await wait(150)
  assert.equal(got.at(-1), now)
  assert.deepEqual(
    got,
    [...got].sort((a, b) => a - b),
  )

  broken = true
  push()
  await wait(80)
  broken = false
  now = 99
  push()
  await wait(80)
  assert.equal(got.at(-1), 99)
})

/** 假的 aliyun 命令：sts 第几次（$n）怎么回由 body 写；返回被叫过的子命令 */
async function fakeAliyun(body: string) {
  const bin = await mkdtemp(path.join(data, 'bin-'))
  const calls = path.join(bin, 'calls')
  await writeFile(
    path.join(bin, 'aliyun'),
    `#!/bin/bash
echo "$1" >> ${calls}
[ "$1" = sts ] || { echo 3.0.0; exit; }
n=$(grep -c sts ${calls})
${body}
echo '{"AccountId":"1","Arn":"acs:ram::1:user/x"}'
`,
  )
  await chmod(path.join(bin, 'aliyun'), 0o755)
  process.env.PATH = `${bin}:${process.env.PATH}`
  return async () => (await readFile(calls, 'utf8').catch(() => '')).trim().split('\n')
}

test(
  'frp：查阿里云登录很慢时，页面最后收到的是现在的状态，查登录只起一遍进程',
  {
    skip: process.platform === 'win32',
  },
  async () => {
    // 头一次要连外网，慢；之后快
    const calls = await fakeAliyun('[ $n = 1 ] && sleep 1 || sleep 0.1')
    const { pageEventsApi } = await import('../page-events.ts')
    const { frpc, push } = await import('./frp/state.ts')
    const stop = new AbortController()
    const reader = (await pageEventsApi().request('/events', { signal: stop.signal })).body!.getReader()
    const got: string[] = []
    void (async () => {
      const dec = new TextDecoder()
      let text = ''
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        text += dec.decode(r.value)
        const parts = text.split('\n\n')
        text = parts.pop()!
        for (const p of parts) {
          const m = /^event: frp$[^]*^data: (.*)$/m.exec(p)
          if (m) got.push((JSON.parse(m[1]) as { overview: { frpc: { state: string } } }).overview.frpc.state)
        }
      }
    })().catch(() => {})
    await wait(50)
    frpc.state = 'starting'
    push()
    await wait(400)
    frpc.state = 'running'
    push()
    await wait(1500)
    assert.equal(got.at(-1), 'running')
    assert.deepEqual(await calls(), ['version', 'sts'])
    await reader.cancel()
    stop.abort()
  },
)

test(
  'frp：查登录查到一半时登录好了，重查得到的是登录后的，登录前那一次晚回来也不盖掉',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const { aliyunCliState, refreshAliyunCli } = await import('./frp/state.ts')
    // 上一条查到的登录情况过期
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * 60_000 })
    const calls = await fakeAliyun('[ $n = 1 ] && { sleep 1; exit 1; }')
    const before = aliyunCliState()
    while (!(await calls()).includes('sts')) await wait(20)
    refreshAliyunCli()
    assert.equal((await aliyunCliState()).authed, true)
    assert.equal((await before).authed, true)
    assert.equal((await aliyunCliState()).authed, true)
  },
)
