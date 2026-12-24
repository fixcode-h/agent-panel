import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Settings } from '../../shared/schema.ts'

// 设置按合并存：只带改动的字段，服务端拿最新的一份合。以前是整份覆盖，开着两个页面时后存的把先存的改回去
const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-settings-patch-'))
process.env.AGENT_PANEL_DATA = dir
process.env.LANG = 'en_US.UTF-8'
const file = path.join(dir, 'settings.json')
const onDisk = () => JSON.parse(readFileSync(file, 'utf8'))
writeFileSync(
  file,
  JSON.stringify({
    defaultsVersion: 5,
    userName: '原来的名字',
    clis: { codex: { enabled: true, options: { fast: true } }, claude: { defaultModel: 'sonnet' } },
    plugins: { tables: { enabled: true, config: { path: 'x' } } },
  }),
)

const { settingsApi } = await import('./settings.ts')
const { getSettings, updateSettings } = await import('../settings.ts')
const { secretStore } = await import('../secrets/store.ts')
const { pageEventsApi } = await import('../page-events.ts')
const { openPage } = await import('../tasks/push/test-kit.ts')
const { getLang } = await import('../../shared/i18n.ts')
const { replyLang } = await import('../../shared/prompt-lang.ts')

const saves: [number, number][] = [] // 存好后告诉接线的（采样间隔改了马上重排靠它）
const api = settingsApi((prev, saved) => void saves.push([prev.memorySampleSeconds, saved.memorySampleSeconds]))
const send = async (method: string, body?: unknown) => {
  const res = await api.request('/', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Settings & { error: string } }
}

test('同时来的几次改动都留着（服务刚启动、设置还没读进内存时也是），文件里也是', async () => {
  const all = await Promise.all([
    send('PATCH', { userName: '小明' }),
    send('PATCH', { appearance: { fontSize: 15 } }),
    send('PATCH', { clis: { codex: { enabled: false } } }),
    updateSettings((s) => ({ ...s, openBrowser: false })),
  ])
  assert.ok(all.slice(0, 3).every((r) => (r as { status: number }).status === 200))
  const s = onDisk()
  assert.deepEqual([s.userName, s.appearance.fontSize, s.openBrowser], ['小明', 15, false])
  assert.equal(s.clis.codex.enabled, false)
  assert.equal(s.clis.codex.options.fast, true, '同一个 CLI 的别的设置不动')
  assert.equal(s.clis.claude.defaultModel, 'sonnet', '别的 CLI 不动')
  assert.deepEqual((await send('GET')).body, s)
  await send('PATCH', { memorySampleSeconds: 77 })
  assert.deepEqual([saves.at(-1)?.[0] !== 77, saves.at(-1)?.[1]], [true, 77])
})

test('不认得的字段、不能从这里改的字段、不合法的值：报错，什么都不存', async () => {
  const before = onDisk()
  for (const [patch, why] of [
    [{ userName: '小红', nope: 1 }, /nope/],
    [{ plugins: { tables: { enabled: false } } }, /plugins/],
    [{ userName: '小红', openBrowser: 'yes' }, /openBrowser/],
  ] as const) {
    const r = await send('PATCH', patch)
    assert.equal(r.status, 400)
    assert.match(r.body.error, why)
  }
  assert.deepEqual(onDisk(), before)
})

test('null 去掉一条、恢复默认；表里不认得的 CLI 不存', async () => {
  const r = await send('PATCH', { userName: null, clis: { claude: null, 'no-such-cli': { enabled: true } } })
  assert.equal(r.body.userName, '')
  assert.deepEqual(Object.keys(r.body.clis), ['codex'])
})

test('页面回报的浏览器语言：别的设置怎么存都不丢，交给 Agent 的回复语言也不变', async () => {
  await send('PATCH', { browserLang: 'zh' })
  assert.equal(getLang(), 'zh')
  await send('PATCH', { userName: '小明' })
  const { browserLang: _drop, ...old } = onDisk()
  const saved = await send('PUT', { ...old, userName: '小红' })
  assert.deepEqual([saved.body.browserLang, onDisk().browserLang, replyLang()], ['zh', 'zh', 'zh'])
})

test('整份提交的旧写法（更新前就开着的页面）：没带的不动，插件的开关不跟着变', async () => {
  await send('PATCH', { backgroundLimit: 5 })
  const r = await send('PUT', { userName: '旧页面', plugins: {}, defaultsVersion: 1, removedLongAgo: 1 })
  assert.equal(r.status, 200)
  assert.deepEqual([r.body.userName, r.body.backgroundLimit, r.body.defaultsVersion], ['旧页面', 5, 5])
  assert.equal(r.body.plugins.tables?.enabled, true)
  assert.equal('removedLongAgo' in r.body, false)
})

test('存好后通知开着的页面；内容没变不通知', async () => {
  const events = pageEventsApi()
  const page = await openPage((p, init) => events.request(p.slice(4), init))
  await send('PATCH', { userName: '通知' })
  assert.deepEqual((await page.next('changed'))?.data, { type: 'changed', what: 'settings' })
  await send('PATCH', { userName: '通知' })
  assert.equal(await page.next('changed', 50), null)
  // 没写成文件的不通知；原样再存一次写成了要通知，虽然内容和内存里的一样
  const change = () => updateSettings((s) => ({ ...s, userName: '写不进去' }))
  rmSync(file)
  mkdirSync(file)
  await assert.rejects(change())
  assert.equal(await page.next('changed', 50), null)
  rmdirSync(file)
  await change()
  assert.equal(onDisk().userName, '写不进去')
  assert.deepEqual((await page.next('changed'))?.data, { type: 'changed', what: 'settings' })
  await page.close()
})

test('密钥只回末四位：改别的项、整份存回去、改名都不丢；填新的才换，清空就是清空', async () => {
  const key = 'relay-key-for-test-9f31'
  const token = 'gateway-token-for-test-77aa'
  const other = 'replaced-elsewhere-0000'
  await send('PATCH', {
    apis: [
      { id: 'r1', name: '中转', baseUrl: 'https://relay.example/v1', apiKey: key, models: ['m'] },
      { id: 'r2', name: '备用', apiKey: 'short' },
    ],
    clis: {
      codex: {
        env: [
          { key: 'MY_AUTH_TOKEN', value: token },
          { key: 'HTTPS_PROXY', value: `http://u:${'login-word'}@proxy.example:7890` },
          { key: 'NO_PROXY', value: 'localhost' },
          { key: 'MAX_OUTPUT_TOKENS', value: '32000' },
        ],
      },
    },
  })
  const got = (await send('GET')).body
  assert.deepEqual(
    got.apis.map((a) => a.apiKey),
    ['••••9f31', '••••'],
  )
  // 不是密钥的变量照常给原文，用户要看着改
  assert.deepEqual(
    got.clis.codex.env.map((e) => e.value),
    ['••••77aa', '••••7890', 'localhost', '32000'],
  )
  assert.doesNotMatch(JSON.stringify(got), /for-test|login-word|short/)

  // 供应商的密钥加密存放，设置文件里是空的；CLI 环境变量还在文件里
  const secrets = async () => {
    const s = onDisk() as Settings
    assert.deepEqual([...new Set(s.apis.map((a) => a.apiKey))], [''], '设置文件里没有供应商的密钥')
    const { values } = await secretStore(dir).all('api')
    const used = (await getSettings()).apis.map((a) => a.apiKey)
    assert.deepEqual(
      used,
      s.apis.map((a) => values[a.id]),
      '服务端用的就是存着的那把',
    )
    return [...used, ...s.clis.codex.env.map((e) => e.value)]
  }
  const kept = await secrets()
  assert.deepEqual(kept.slice(0, 3), [key, 'short', token])
  // 改 API 的别的字段（列表整个提交，密钥是遮过的）、旧页面整份存回去、变量改名
  const renamed = got.apis.map((a) => ({ ...a, name: `${a.name} 改名` }))
  const r = await send('PATCH', { apis: renamed })
  assert.doesNotMatch(JSON.stringify(r.body), /for-test|login-word|short/, '存好后回的也是遮过的')
  assert.deepEqual(await secrets(), kept)
  await send('PUT', { ...got, userName: '整份' })
  assert.deepEqual(await secrets(), kept)
  const env = got.clis.codex.env.map((e) => (e.key === 'MY_AUTH_TOKEN' ? { ...e, key: 'OTHER_TOKEN' } : e))
  await send('PATCH', { clis: { codex: { env } } })
  assert.deepEqual(await secrets(), kept)
  // 别的标签页刚换过密钥，这一页手上还是旧的末四位：以存着的为准
  await send('PATCH', { apis: [{ ...got.apis[0], apiKey: other }, got.apis[1]] })
  await send('PATCH', { apis: renamed })
  assert.equal((await secrets())[0], other)
  await send('PATCH', { apis: [{ ...got.apis[0], apiKey: '' }, got.apis[1]] })
  assert.deepEqual((await secretStore(dir).all('api')).values, { r2: 'short' })
  // 对不上任何一把（新加的一条带着遮过的密钥）：报错说清楚，什么都不存
  const before = onDisk()
  const bad = await send('PATCH', { apis: [{ id: 'nope', name: '抄来的', apiKey: '••••1234' }] })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /重新填[\s\S]*抄来的/)
  assert.deepEqual(onDisk(), before)
})

test('环境变量的密钥跟着末四位走：改名、对调之后存的就是页面上显示的那把；别的标签页刚换过的不改回去', async () => {
  const [one, two, three] = ['env-secret-for-test-1111', 'env-secret-for-test-2222', 'env-secret-for-test-3333']
  const save = async (env: { key: string; value: string }[]) => {
    const r = await send('PATCH', { clis: { codex: { env } } })
    return { status: r.status, raw: (onDisk() as Settings).clis.codex.env.map((e) => [e.key, e.value]) }
  }
  const start = [
    { key: 'A_TOKEN', value: one },
    { key: 'B_TOKEN', value: two },
  ]
  await save(start)
  // 删掉 B、把 A 改名成 B：名字和存着的 B 一样，但页面上写的是 A 那把
  assert.deepEqual((await save([{ key: 'B_TOKEN', value: '••••1111' }])).raw, [['B_TOKEN', one]])
  await save(start)
  const swapped = [
    { key: 'A_TOKEN', value: '••••2222' },
    { key: 'B_TOKEN', value: '••••1111' },
  ]
  assert.deepEqual((await save(swapped)).raw, [
    ['A_TOKEN', two],
    ['B_TOKEN', one],
  ])
  // 两个变量本来是同一把，别的标签页换掉了 A；这一页手上还是旧的，改别的行时不能把 A 改回去
  await save([
    { key: 'A_TOKEN', value: three },
    { key: 'B_TOKEN', value: one },
  ])
  const stale = [
    { key: 'A_TOKEN', value: '••••1111' },
    { key: 'B_TOKEN', value: '••••1111' },
    { key: 'NO_PROXY', value: 'localhost' },
  ]
  assert.deepEqual((await save(stale)).raw, [
    ['A_TOKEN', three],
    ['B_TOKEN', one],
    ['NO_PROXY', 'localhost'],
  ])
  // 在圆点后面接着敲：既不是原来那把也不是新的，不能悄悄当成没改
  assert.equal((await save([{ key: 'B_TOKEN', value: '••••1111-more' }])).status, 400)
})

test('识别到的 API 也只给末四位：存进来时换成本机配置里的原文，还没存就能拿来测试连接', async () => {
  const { accountsApi } = await import('../accounts.ts')
  const key = 'detected-key-for-test-5b2e'
  Object.assign(process.env, { OPENAI_BASE_URL: 'https://found.example/v1', OPENAI_API_KEY: key })
  const list = (await (await accountsApi().request('/detected-apis')).json()) as {
    cli: string
    api: { name: string }
  }[]
  assert.doesNotMatch(JSON.stringify(list), /for-test/)
  const found = list.find((d) => d.cli === 'codex')!.api
  const add = { ...found, id: 'new1', name: '识别到的' }
  const { storedKey } = await import('../secrets/settings.ts')
  assert.equal(((await storedKey(add as never)) as { apiKey: string }).apiKey, key)
  assert.equal((await send('PATCH', { apis: [add] })).status, 200)
  assert.equal((await getSettings()).apis[0].apiKey, key)
})
