/**
 * 一处没接住的错误不该让整个面板退出（server/runtime/crash-guard.ts）：真服务端里有对话在跑时，
 * 起不来的外部程序、连不上的端口、写满的磁盘都只记日志并推给页面，对话接着跑完；
 * 程序自己的错误照旧退出，但先把说到一半的话写盘、停掉 CLI，重启后问要不要接着做。
 *
 * 不用 harness：这里要看着服务退出、再用同一个数据目录起一次，harness 把服务退出当成失败。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openPage } from '../../server/tasks/push/test-kit.ts'
import { readLog } from './read-log.mjs'
import { startServer } from './spawn-server.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const tmp = mkdtempSync(path.join(tmpdir(), 'agent-panel-crash-'))
const at = (name) => path.join(tmp, name)
const calls = at('calls.jsonl')
const fault = at('fault')
mkdirSync(at('home'))
mkdirSync(at('app'))
const env = {
  AGENT_PANEL_DATA: at('data'),
  // 运行日志写在程序目录：指到临时目录，好核对写了什么，也不往仓库里写
  AGENT_PANEL_APP_DIR: at('app'),
  HOME: at('home'),
  USERPROFILE: at('home'),
  LANG: 'zh_CN.UTF-8',
  FAKE_CLI_LOG: calls,
  FAULT_INJECT_FILE: fault,
  NODE_OPTIONS: `--import ${pathToFileURL(path.join(root, 'scripts/e2e/fixtures/fault-inject.mjs')).href}`,
}

/** 一段慢慢往外说的回复：每 50 毫秒一句，说到一半时最新的几句只在内存里，正好测退出前写没写盘 */
const talk = (rounds) => {
  const ev = (event) => ({ type: 'stream_event', session_id: 's', event })
  const lines = [
    { type: 'system', subtype: 'init', session_id: 's', model: 'claude-fake' },
    ev({ type: 'message_start' }),
    ev({ type: 'content_block_start', content_block: { type: 'text' } }),
  ]
  for (let i = 1; i <= rounds; i++)
    lines.push({
      ...ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: `第${i}句。` } }),
      _t: i * 500,
    })
  return [
    ...lines,
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '说完了',
      session_id: 's',
      usage: {},
      _t: rounds * 500,
    },
  ]
}
const FIRST = 60
writeFileSync(at('talk.jsonl'), [...talk(FIRST), ...talk(400)].map((x) => JSON.stringify(x)).join('\n'))
writeFileSync(`${calls}.replay-src`, at('talk.jsonl'))

const servers = new Set()
process.on('exit', () => {
  for (const s of servers) s.stop()
  rmSync(tmp, { recursive: true, force: true })
})
async function start() {
  const s = await startServer({ root, shardName: 'crash-guard', env })
  servers.add(s)
  const exited = new Promise((r) => s.child.on('exit', (code) => r(code)))
  const call = async (method, url, body) => {
    const r = await fetch(s.baseUrl + url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    assert.ok(r.ok, `${method} ${url} -> ${r.status}`)
    return r.json()
  }
  return { ...s, call, exited }
}
async function until(fn, label, timeout = 15_000) {
  const end = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`等待超时：${label}`)
    await new Promise((r) => setTimeout(r, 30))
  }
}
const logs = () =>
  readdirSync(at('app/logs'))
    .map((f) => readFileSync(at(`app/logs/${f}`), 'utf8'))
    .join('\n')
const step = (name) => console.log(`✓ ${name}`)

let s = await start()
const fakeCli = path.join(root, 'scripts/fake-cli/fake-cli.mjs')
await s.call('PUT', '/settings', {
  clis: { claude: { enabled: true, command: fakeCli, defaultModel: '', permission: '', extraArgs: [], env: [] } },
})
const chat = (prompt) => s.call('POST', '/tasks', { projectId: '', mode: 'chat', agentId: '', cli: 'claude', prompt })
/** 对话里 Agent 说到第几句了 */
const said = (task) =>
  Number(
    /第(\d+)句。(?!.*第\d+句。)/s.exec(task.messages.filter((m) => m.role === 'agent').at(-1)?.text ?? '')?.[1] ?? 0,
  )

// ---- 外面的东西不对：面板不退，页面收到提示，对话接着跑完 ----
const page = await openPage((url, init) => fetch(`${s.baseUrl}${url}`, init))
const first = await chat('慢慢说')
await until(async () => said(await s.call('GET', `/tasks/${first.id}`)) > 3, '第一个对话开始说话')
for (const [name, kind, message] of [
  ['spawn', 'program', /no-such-program-for-test/],
  ['connect', 'connect', /ECONNREFUSED/],
  ...(existsSync('/dev/full') ? [['disk', 'file', /ENOSPC/]] : []),
]) {
  writeFileSync(fault, name)
  const got = await page.next('panel-fault')
  assert.ok(got, `${name}：页面收到提示`)
  assert.equal(got.data.fault.kind, kind)
  assert.match(got.data.fault.message, message)
  assert.match(logs(), message, `${name}：写进运行日志`)
  // 同一种错误再来一次不再推
  writeFileSync(fault, name)
  await until(() => !existsSync(fault), `${name}：第二次也造出来了`)
}
assert.equal(await page.next('panel-fault', 300), null, '重复出现的合并，不一条条推')
const done = await until(async () => {
  const t = await s.call('GET', `/tasks/${first.id}`)
  return t.turnDoneAt && t
}, '第一个对话说完')
assert.equal(said(done), FIRST, '中间没断，一句不少')
step('有对话在跑时，程序起不来、端口连不上、磁盘写满都不退出，页面收到提示，对话跑完')

// ---- 程序自己的错误：照旧退出，但先写盘、停 CLI ----
const second = await chat('再慢慢说')
const seen = await until(async () => {
  const n = said(await s.call('GET', `/tasks/${second.id}`))
  return n > 10 && n
}, '第二个对话说到一半')
const pid = readLog(calls).at(-1).pid
writeFileSync(fault, 'throw')
const t0 = Date.now()
assert.notEqual(await s.exited, 0, '以非 0 退出，托盘和系统服务据此拉起')
assert.ok(Date.now() - t0 < 5000, `收拾最多 3 秒，实际 ${Date.now() - t0} 毫秒`)
await until(() => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}, '在跑的 CLI 停了')
assert.match(logs(), /测试用的程序错误/)

s = await start()
const after = await s.call('GET', `/tasks/${second.id}`)
assert.ok(said(after) >= seen, `退出前看到第 ${seen} 句，重启后只剩第 ${said(after)} 句`)
assert.equal(after.status, 'stopped')
const list = await s.call('GET', '/app/restart-interrupted')
assert.ok(
  list.tasks.some((x) => x.id === second.id),
  '重启后列在「上次有 N 个对话在运行」里',
)
step('程序错误照旧退出：说到一半的话已经写盘，CLI 停了，重启后能接着做')

// 等服务真的退了再收尾：它还在写数据时删临时目录，会剩下半个
s.stop()
await s.exited
console.log('[crash-guard] 全部通过')
process.exit(0)
