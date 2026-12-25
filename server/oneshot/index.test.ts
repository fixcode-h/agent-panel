/** 一次性小活：直连供应商的三种协议、各种失败怎么说、什么时候走 CLI、用量记进账本。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-oneshot-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')
const cliLog = path.join(dir, 'calls.jsonl')
process.env.FAKE_CLI_LOG = cliLog

const { setLang, t } = await import('../../shared/i18n.ts')
const { Settings } = await import('../../shared/schema.ts')
const { agentRun } = await import('../../shared/settings.ts')
const { ONESHOT_JOBS } = await import('../../shared/oneshot/jobs.ts')
const { saveSettings } = await import('../settings.ts')
const { ledgerFor } = await import('../usage/ledger.ts')
const { askOneshot } = await import('./index.ts')
const { askDirect } = await import('./client.ts')
const { runCatalogAgent } = await import('../cli/model-agent-run.ts')
type ApiProtocol = import('../../shared/accounts.ts').ApiProtocol
type SettingsT = import('../../shared/schema.ts').Settings

const KEY = 'sk-xxxx-test'
const sse = (...rows: unknown[]) => rows.map((r) => `data: ${JSON.stringify(r)}\n\n`).join('')

/** 假接口：每条用例换掉 answer；hits 是收到的请求 */
let answer: (req: IncomingMessage, res: ServerResponse) => void
const hits: { url: string; headers: IncomingMessage['headers']; body: any }[] = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    hits.push({ url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
    answer(req, res)
  })
})
let base = ''
before(async () => {
  setLang('zh')
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(async () => {
  server.closeAllConnections()
  await new Promise((ok) => server.close(ok))
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  hits.length = 0
  writeFileSync(cliLog, '')
})
const cliCalls = () => readFileSync(cliLog, 'utf8').split('\n').filter(Boolean).length

const api = (protocol: ApiProtocol) => ({ protocol, baseUrl: base, apiKey: KEY, authHeader: 'x-api-key' as const })
const ask = { model: 'm1', prompt: '起个标题', maxOutput: 100, timeoutMs: 5_000 }

/** 三种协议各说一句「好的」，带思考和用量 */
const streams: Record<ApiProtocol, string> = {
  anthropic: sse(
    { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: '的' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
  ),
  'openai-responses': sse(
    { type: 'response.reasoning_summary_text.delta', delta: '想' },
    { type: 'response.output_text.delta', delta: '好的' },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } },
  ),
  'openai-chat': sse(
    { choices: [{ delta: { reasoning_content: '想' } }] },
    { choices: [{ delta: { content: '好的' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ),
}
const whole: Record<ApiProtocol, unknown> = {
  anthropic: { type: 'message', content: [{ type: 'text', text: '整份' }], stop_reason: 'end_turn' },
  'openai-responses': {
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: '整份' }] }],
  },
  'openai-chat': { choices: [{ message: { content: '整份' }, finish_reason: 'stop' }] },
}
const PATHS = { anthropic: '/v1/messages', 'openai-responses': '/v1/responses', 'openai-chat': '/v1/chat/completions' }

for (const protocol of Object.keys(streams) as ApiProtocol[])
  test(`直连 ${protocol}：流式（汉字从中间断开也不乱）、整份 JSON 都认`, async () => {
    answer = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const all = Buffer.from(streams[protocol])
      // 从「好」字的三个字节中间切开发
      const cut = all.indexOf(Buffer.from('好')) + 1
      res.write(all.subarray(0, cut))
      setTimeout(() => res.end(all.subarray(cut)), 20)
    }
    const seen: string[] = []
    const r = await askDirect(api(protocol), { ...ask, onEvent: (e) => seen.push(`${e.type}:${e.text}`) })
    assert.deepEqual([r.text, r.error], ['好的', undefined])
    assert.deepEqual([r.usage?.inputTokens, r.usage?.outputTokens], [10, 5])
    assert.equal(seen[0], 'thinking:想')
    assert.equal(hits[0].url, PATHS[protocol])
    answer = (_req, res) => res.end(JSON.stringify(whole[protocol]))
    assert.deepEqual(await askDirect(api(protocol), ask).then((x) => [x.text, x.error]), ['整份', undefined])
  })

test('直连失败：带状态码和接口的原话，接口把密钥写回来的也去掉；只请求一次', async () => {
  answer = (_req, res) => res.writeHead(401).end(JSON.stringify({ error: { message: `Incorrect API key: ${KEY}` } }))
  const r = await askDirect(api('openai-chat'), ask)
  assert.equal(r.error, t('接口返回 {status}：{detail}', { status: '401', detail: 'Incorrect API key: ***' }))
  assert.equal(hits.length, 1, '不重试')
})

test('直连断流：没说完就关了、连接被掐断，都算失败，收到的半句留着', async () => {
  const half = sse({ choices: [{ delta: { content: '半句' } }] })
  answer = (_req, res) => res.end(half)
  let r = await askDirect(api('openai-chat'), ask)
  assert.deepEqual([r.text, r.error], ['半句', t('接口没有说完就断开了')])
  answer = (_req, res) => {
    res.write(half)
    setTimeout(() => res.destroy(), 20)
  }
  r = await askDirect(api('openai-chat'), ask)
  assert.equal(r.text, '半句')
  assert.ok(r.error?.startsWith(t('接口说到一半断开了：{error}', { error: '' })), r.error)
})

test('直连超时和用户停止分得清', async () => {
  answer = (_req, res) => void res.write(sse({ choices: [{ delta: { content: '半句' } }] }))
  let r = await askDirect(api('openai-chat'), { ...ask, timeoutMs: 150 })
  assert.match(r.error!, /没有完成，已停止/)
  assert.equal(r.stopped, undefined)
  const stop = new AbortController()
  r = await askDirect(api('openai-chat'), { ...ask, signal: stop.signal, onEvent: () => stop.abort() })
  assert.deepEqual([r.text, r.stopped], ['半句', true])
})

test('直连到输出上限：只有思考没有正文的说清楚是想太久，不当成空结果', async () => {
  answer = (_req, res) =>
    res.end(
      sse(
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想啊想' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 100 } },
      ),
    )
  const r = await askDirect(api('anthropic'), ask)
  assert.match(r.error!, /想得太久/)
  assert.equal(r.usage?.outputTokens, 100, '钱已经花了，用量照样报')
})

const CLAUDE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/fake-cli/fake-cli.mjs')
/** 一家供应商；claude 是用账号登录的假 CLI */
const settingsWith = (over: Record<string, unknown> = {}): SettingsT =>
  Settings.parse({
    language: 'zh',
    defaultCli: 'claude',
    clis: { claude: { command: CLAUDE } },
    apis: [{ id: 'ds', name: '测试供应商', protocol: 'anthropic', baseUrl: base, apiKey: KEY, models: ['m1', 'm2'] }],
    ...over,
  })
const today = async () => Object.values(await ledgerFor(new Date(), new Date())).flat()

test('走供应商的直连、不起 CLI，用量记进账本；最多输出不超过模型自己的上限', async () => {
  const settings = settingsWith()
  await saveSettings(settings)
  answer = (_req, res) => res.end(streams.anthropic)
  const seen: string[] = []
  const r = await askOneshot({
    job: 'summary',
    run: agentRun({ cli: '', model: 'ds::m1' }, settings),
    settings,
    prompt: '总结一下',
    project: 'p1',
    onEvent: (e) => seen.push(e.type),
  })
  assert.deepEqual(r, { text: '好的', direct: true })
  assert.deepEqual([...new Set(seen)], ['thinking', 'text_delta'])
  assert.equal(cliCalls(), 0)
  assert.equal(hits[0].body.model, 'm1', '不带「供应商::」')
  assert.ok(hits[0].body.max_tokens <= ONESHOT_JOBS.summary.maxOutput)
  const row = (await today()).find((x) => x.job === 'summary')
  assert.deepEqual(
    [row?.api, row?.apiName, row?.cli, row?.model, row?.project, row?.runs, row?.inputTokens, row?.outputTokens],
    ['ds', '测试供应商', '', 'm1', 'p1', 1, 10, 5],
  )
})

test('有单价的把这次花了多少带回来（按原币种）；小活的提示词末尾不要求写绝对路径', async () => {
  const base1 = settingsWith()
  const settings = { ...base1, apis: [{ ...base1.apis[0], name: 'DeepSeek', models: ['deepseek-flash'] }] }
  await saveSettings(settings)
  answer = (_req, res) => res.end(streams.anthropic)
  const run = agentRun({ cli: '', model: 'ds::deepseek-flash' }, settings)
  const r = await askOneshot({ job: 'history', run, settings, prompt: '找一遍' })
  assert.deepEqual(Object.keys(r.cost ?? {}), ['CNY'])
  assert.ok(r.cost!.CNY! > 0)
  const said = JSON.stringify(hits[0].body.messages)
  assert.match(said, /继续用中文/)
  assert.doesNotMatch(said, /绝对路径/, '经验、教训里的路径要相对项目根的')
})

test('这家的并发名额占满了：排队时告诉调用方，轮到了再说一声；不用排的不说', async () => {
  const one = settingsWith()
  const settings = { ...one, apis: [{ ...one.apis[0], maxConcurrent: 1 }] }
  await saveSettings(settings)
  const open: ServerResponse[] = []
  answer = (_req, res) => void open.push(res)
  const waits: string[] = []
  const go = (name: string) =>
    askOneshot({
      job: 'history',
      run: agentRun({ cli: '', model: 'ds::m1' }, settings),
      settings,
      prompt: name,
      onWait: (on) => waits.push(`${name}:${on}`),
    })
  const until = async (ok: () => boolean) => {
    while (!ok()) await new Promise((r) => setTimeout(r, 5))
  }
  const first = go('a')
  await until(() => open.length === 1)
  const second = go('b')
  await until(() => waits.length === 1)
  assert.deepEqual(waits, ['b:true'])
  open[0].end(streams.anthropic)
  assert.equal((await first).text, '好的')
  await until(() => open.length === 2)
  open[1].end(streams.anthropic)
  assert.equal((await second).text, '好的')
  assert.deepEqual(waits, ['b:true', 'b:false'])
})

test('直连失败不退回 CLI，错误里写明是哪一家', async () => {
  const settings = settingsWith()
  await saveSettings(settings)
  answer = (_req, res) => res.writeHead(402).end(JSON.stringify({ error: { message: 'Insufficient Balance' } }))
  const run = agentRun({ cli: '', model: 'ds::m1' }, settings)
  const r = await askOneshot({ job: 'title', run, settings, prompt: 'x' })
  assert.equal(r.text, '')
  assert.match(r.error!, /测试供应商[\s\S]*402[\s\S]*Insufficient Balance/)
  assert.deepEqual([hits.length, cliCalls()], [1, 0])
})

test('到了全局上限：走供应商的一个请求都不发', async () => {
  const settings = settingsWith({ spend: { cap: 0.01, period: 'day', currency: 'USD' } })
  // 先记一笔有价钱的：官方模型按官方价算
  settings.apis[0].models = ['deepseek-chat']
  await saveSettings(settings)
  answer = (_req, res) =>
    res.end(
      sse(
        { type: 'message_start', message: { usage: { input_tokens: 1_000_000 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1_000_000 } },
      ),
    )
  const run = agentRun({ cli: '', model: 'ds::deepseek-chat' }, settings)
  const first = await askOneshot({ job: 'title', run, settings, prompt: 'x' })
  assert.equal(first.error, undefined)
  const second = await askOneshot({ job: 'title', run, settings, prompt: 'x' })
  assert.match(second.error!, /全局上限/)
  assert.equal(hits.length, 1)
})

test('用账号登录的、要读项目的走 CLI，用量一样进账本', async () => {
  const settings = settingsWith()
  await saveSettings(settings)
  const before = (await today()).filter((x) => x.job === 'title' && x.cli === 'claude').length
  let r = await askOneshot({
    job: 'title',
    run: agentRun({ cli: 'claude', model: '' }, settings),
    settings,
    prompt: '你好',
    cli: { textOnly: true },
  })
  assert.deepEqual([r.direct, r.error], [false, undefined])
  assert.ok(r.text)
  assert.equal(cliCalls(), 1)
  const rows = (await today()).filter((x) => x.job === 'title' && x.cli === 'claude')
  assert.equal(rows.length, before + 1)
  assert.equal(rows[0].api, '')
  // 换了极简系统提示的，回复语言补在提示词最后；标题跟着用户说的话，不补
  assert.doesNotMatch(readFileSync(cliLog, 'utf8'), /继续用中文/)
  writeFileSync(cliLog, '')
  await askOneshot({
    job: 'history',
    run: agentRun({ cli: 'claude', model: '' }, settings),
    settings,
    prompt: '找一遍',
    cli: { textOnly: true },
  })
  assert.match(readFileSync(cliLog, 'utf8'), /找一遍[^]*继续用中文/)
  writeFileSync(cliLog, '')
  r = await askOneshot({
    job: 'docs',
    run: agentRun({ cli: '', model: 'ds::m1' }, settings),
    settings,
    prompt: '你好',
    needsCli: true,
  })
  assert.equal(r.direct, false)
  assert.deepEqual([hits.length, cliCalls()], [0, 1])
  // CLI 报的是它自己的模型名（中转常报内部名字）：按选的那个记，不然没有单价、不算进上限
  assert.equal((await today()).find((x) => x.job === 'docs')?.model, 'm1')
  // 模型目录的联网查询也起 CLI，不在小活那张表里：漏记的话，走供应商时这笔钱不算进全局上限
  const job = { cli: 'claude', text: '', abort: new AbortController() }
  assert.equal(await runCatalogAgent(job, '查一下 m1', 1), undefined)
  assert.equal((await today()).filter((x) => x.job === 'lookup' && x.cli === 'claude' && x.inputTokens > 0).length, 1)
})

test('密钥只写在 CLI 环境变量里的老配置：面板手里没有，照旧由 CLI 跑；哪儿都没有就说没填，不起 CLI', async () => {
  const bare = { id: 'rl', name: '中转', protocol: 'anthropic', baseUrl: 'https://rl.example.com', models: ['m1'] }
  const bound = (env: object[]) =>
    settingsWith({ apis: [bare], clis: { claude: { authMode: 'api', apiId: 'rl', env, command: CLAUDE } } })
  const run = async (settings: SettingsT) => {
    await saveSettings(settings)
    return askOneshot({ job: 'title', run: agentRun({ cli: '', model: '' }, settings), settings, prompt: '你好' })
  }
  const ok = await run(bound([{ key: 'ANTHROPIC_API_KEY', value: KEY }]))
  assert.deepEqual([ok.direct, ok.error, cliCalls()], [false, undefined, 1])
  assert.match((await run(bound([]))).error!, /中转 还没填密钥/)
  assert.equal(cliCalls(), 1)
})

test('供应商删掉了、要用的 CLI 停用了：不发请求也不起 CLI，说清原因', async () => {
  const settings = settingsWith({ clis: { claude: { enabled: false } } })
  await saveSettings(settings)
  const gone = await askOneshot({
    job: 'title',
    run: agentRun({ cli: '', model: 'no::m' }, settings),
    settings,
    prompt: '',
  })
  assert.match(gone.error!, /供应商已经删掉了/)
  const off = await askOneshot({
    job: 'title',
    run: agentRun({ cli: 'claude', model: '' }, settings),
    settings,
    prompt: '',
  })
  assert.match(off.error!, /停用/)
  assert.deepEqual([hits.length, cliCalls()], [0, 0])
})
