import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { getCli } from '../../shared/clis.ts'
import {
  ApiConfig,
  CliAuth,
  apiInjection,
  apiModelIdFor,
  apiModelList,
  apiProvider,
  fillEdits,
  dropEmptyBaseUrl,
  modelForProtocol,
  modelsForProtocol,
  pruneModelEntries,
  pruneProviderEntries,
  sameApi,
  setModelEfforts,
  setModelInput,
  setModelLimits,
} from '../../shared/accounts.ts'
import { mergeJson, fetchApiBalance, fetchApiModels } from '../accounts.ts'
import { probeApiModel } from '../oneshot/probe.ts'
import { speedTestApi } from './api-speed.ts'
import { toApi } from './api-detect.ts'
import { agentRun, defaultSettings } from '../../shared/settings.ts'
import { CliSettings } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'

const auth = CliAuth.parse({
  home: '~',
  api: {
    protocols: ['openai-responses'],
    defaultProvider: 'agentpanel',
    modelSource: 'cli',
    modelPrefix: '{provider}/',
    env: { KEY: '{apiKey}' },
    args: ['--provider', '{provider}'],
    edits: [
      {
        file: 'providers.json',
        merge: true,
        set: {
          'provider.{provider}': {
            name: '{name}',
            baseURL: '{baseUrl}',
            api: '{wire}',
            models: '{models}',
          },
        },
      },
    ],
    wire: { 'openai-responses': 'openai-responses' },
  },
})

test('API provider：显式值优先，否则从 API 名称生成', () => {
  const a = ApiConfig.parse({ id: '1', name: 'CodeG', models: [] })
  assert.equal(apiProvider(a), 'codeg')
  assert.equal(apiProvider({ ...a, provider: 'tokenapi' }), 'tokenapi')
})

test('API 注入：provider 写进配置键，provider 前缀的模型在 provider 配置里去掉前缀', () => {
  const api = ApiConfig.parse({
    id: '1',
    name: 'codeg',
    protocol: 'openai-responses',
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    models: ['deepseek/deepseek-v4-flash-responses', 'codeg/gpt-6-astra'],
  })
  const inj = apiInjection(auth, api)
  assert.deepEqual(inj.args, ['--provider', 'codeg'])
  assert.deepEqual((inj.edits[0].set['provider.codeg'] as any).models, {
    'deepseek/deepseek-v4-flash-responses': {},
    'gpt-6-astra': {},
  })
  assert.equal(inj.edits[0].merge, true)
})

test('接口地址为空时不写 Pi 的 models.json：宁可这一轮不写，也不留下坏 provider', () => {
  const def = getCli('pi')!
  // 名称对不上内置厂家、地址也留空：apiBaseUrl 给不出地址
  const api = ApiConfig.parse({ id: '1', name: '自建中转', protocol: 'openai-chat', apiKey: 'sk-x', models: ['m'] })
  const missing = apiInjection(def.auth!, api)
  assert.equal(missing.missingBaseUrl, true)
  assert.deepEqual(missing.edits, [])
  // 有地址时照常写，写出的 provider 带非空 baseUrl（Pi 的 schema 要求至少 1 个字符）
  const ok = apiInjection(def.auth!, { ...api, baseUrl: 'https://relay.example.com/v1' })
  assert.equal(ok.missingBaseUrl, false)
  const provider = ok.edits[0].set[`providers.${ok.provider}`] as Record<string, unknown>
  assert.equal(provider.baseUrl, 'https://relay.example.com/v1')
})

test('写 Pi 配置前只删空的 baseUrl 键，provider 和 models 都保留', () => {
  const data = {
    providers: {
      // 内置 provider 带了一个空地址：删掉键，模型和覆盖保留
      deepseek: { baseUrl: '', api: 'openai-completions', models: [{ id: 'deepseek-chat', baseUrl: '' }] },
      // 内置 provider 不带地址本来就合法，不要动
      anthropic: { modelOverrides: { 'claude-opus-4-7': { reasoning: true } } },
      mine: { baseUrl: 'https://mine.example.com/v1', api: 'openai-completions', models: [] },
    },
  }
  assert.equal(dropEmptyBaseUrl(data, 'providers', 'baseUrl'), true)
  // 空键被删掉，provider 和它的模型都还在；没带地址的 provider 不受影响
  assert.deepEqual(Object.keys(data.providers), ['deepseek', 'anthropic', 'mine'])
  assert.equal('baseUrl' in data.providers.deepseek, false)
  assert.deepEqual(data.providers.deepseek.models, [{ id: 'deepseek-chat' }])
  assert.equal(data.providers.mine.baseUrl, 'https://mine.example.com/v1')
  // 已经都合法时不再改动
  assert.equal(dropEmptyBaseUrl(data, 'providers', 'baseUrl'), false)
  // Pi 的定义里接上了这两步：空地址不写、写前删空键
  const api = getCli('pi')!.auth!.api!
  assert.equal(api.requireBaseUrl, true)
  assert.equal(api.dropEmptyBaseUrl?.at, 'providers')
})

test('API 模型 ID：显示和传给 CLI 时补 provider 前缀，已经有的不重复', () => {
  const api = ApiConfig.parse({ id: '1', name: 'codeg', models: ['a', 'codeg/b'] })
  assert.deepEqual(apiModelList(api, 'codeg/'), ['codeg/a', 'codeg/b'])
})

test('API 模式模型：旧的无前缀 ID 补当前 provider，已带前缀和档位不动', () => {
  const api = ApiConfig.parse({ id: '1', name: 'codeg', models: ['deepseek/x', 'gpt-6.1-sol'] })
  const auth = CliAuth.parse({
    home: '~',
    api: { protocols: ['openai-responses'], modelPrefix: '{provider}/' },
  })
  assert.equal(apiModelIdFor('deepseek/x', auth, api), 'codeg/deepseek/x')
  assert.equal(apiModelIdFor('codeg/gpt-6.1-sol', auth, api), 'codeg/gpt-6.1-sol')
  assert.equal(apiModelIdFor('@high', auth, api), '@high')
})

test('识别 API：provider 用 CLI 配置里的键', () => {
  const def = getCli('commandcode')!
  const src = def.auth!.apiSources.find((s) => s.file.includes('providers.json'))!
  const api = toApi(
    def,
    src,
    'tokenapi',
    {
      name: 'HappyElements TokenAPI',
      baseURL: 'https://tokenapi.example.com',
      apiKey: 'k',
      api: 'anthropic-messages',
      models: { 'deepseek/deepseek-v4-flash': {} },
    },
    {},
  )!
  assert.equal(api.provider, 'tokenapi')
  assert.deepEqual(api.models, ['deepseek/deepseek-v4-flash'])
})

test('账号还原：provider 占位用最后选用的 API 填', () => {
  const api = ApiConfig.parse({ id: '1', name: 'codeg' })
  const edits = fillEdits(
    [{ file: 'x.json', format: 'json', set: {}, merge: false, unset: ['provider.{provider}'] }],
    auth,
    api,
  )
  assert.deepEqual(edits[0].unset, ['provider.codeg'])
})

test('账号还原：API 已被移除时仍按上一次的 provider 删除接口', () => {
  const edits = fillEdits(
    [{ file: 'x.json', format: 'json', set: {}, merge: false, unset: ['provider.{provider}'] }],
    auth,
    undefined,
    'cc',
  )
  assert.deepEqual(edits[0].unset, ['provider.cc'])
})

test('识别 API：面板自己写入的 provider 不算', () => {
  const def = getCli('commandcode')!
  const src = def.auth!.apiSources.find((s) => s.file.includes('providers.json'))!
  assert.equal(
    toApi(
      def,
      src,
      'codeg',
      { baseURL: 'https://example.com', apiKey: 'k', api: 'openai-responses', models: { a: {} } },
      {},
      new Set(['codeg']),
    ),
    null,
  )
})

test('JSON 编辑 merge：保留已有 provider 的模型元数据', () => {
  const base = { provider: { codeg: { name: 'old', models: { a: { contextWindow: 1000 } } } } }
  const patch = { provider: { codeg: { name: 'new', models: { a: {}, b: {} } } } }
  assert.deepEqual(mergeJson(base, patch), {
    provider: { codeg: { name: 'new', models: { a: { contextWindow: 1000 }, b: {} } } },
  })
})

test('同一个 API：地址和密钥一样就算，协议和 /v1 不影响', () => {
  assert.ok(sameApi({ baseUrl: 'https://x.example', apiKey: 'k' }, { baseUrl: 'https://x.example/v1/', apiKey: 'k' }))
  assert.ok(!sameApi({ baseUrl: 'https://x.example', apiKey: 'k' }, { baseUrl: 'https://x.example/v1', apiKey: 'k2' }))
  assert.ok(!sameApi({ baseUrl: 'https://x.example/a', apiKey: 'k' }, { baseUrl: 'https://x.example/b', apiKey: 'k' }))
})

test('按协议过滤模型：不带后缀通用，别的协议后缀隐藏，换协议自动换后缀', () => {
  const all = ['x', 'x-anthropic', 'x-anthropic-messages', 'x-responses', 'x-chat']
  assert.deepEqual(modelsForProtocol(all, 'anthropic'), ['x', 'x-anthropic', 'x-anthropic-messages'])
  assert.deepEqual(modelsForProtocol(all, 'openai-responses'), ['x', 'x-responses'])
  assert.deepEqual(modelsForProtocol(all, 'openai-chat'), ['x', 'x-chat'])
  const a = modelsForProtocol(all, 'anthropic')
  assert.equal(modelForProtocol('x-responses', 'anthropic', a), 'x-anthropic')
  assert.equal(modelForProtocol('x', 'anthropic', a), 'x')
  assert.equal(modelForProtocol('unknown', 'anthropic', a), 'x')
})

test('换协议时没有对应后缀，就用同名的通用模型，不跳到列表第一个', () => {
  const models = ['gpt-6.1-sol', 'deepseek/deepseek-v4-flash-responses', 'deepseek/deepseek-v4-flash']
  const allowed = modelsForProtocol(models, 'openai-chat')
  assert.deepEqual(allowed, ['gpt-6.1-sol', 'deepseek/deepseek-v4-flash'])
  assert.equal(
    modelForProtocol('deepseek/deepseek-v4-flash-responses', 'openai-chat', allowed),
    'deepseek/deepseek-v4-flash',
  )
})

test('只留一份接口配置：同地址和密钥的旧 provider 删掉，不同接口保留', () => {
  const data = {
    provider: {
      active: { baseURL: 'https://x.example', apiKey: 'k' },
      old: { baseURL: 'https://x.example/v1', apiKey: 'k' },
      other: { baseURL: 'https://y.example', apiKey: 'k' },
    },
  }
  const keys = { baseUrl: 'baseURL', apiKey: 'apiKey' }
  assert.equal(
    pruneProviderEntries(data, 'provider', 'active', { baseUrl: 'https://x.example', apiKey: 'k' }, keys),
    true,
  )
  assert.deepEqual(Object.keys(data.provider), ['active', 'other'])
  assert.equal(
    pruneProviderEntries(data, 'provider', 'active', { baseUrl: 'https://x.example', apiKey: 'k' }, keys),
    false,
  )
  // 正在用的 provider 不在配置里时不动，避免把配置删空
  const missing = { provider: { old: { baseURL: 'https://x.example', apiKey: 'k' } } }
  assert.equal(
    pruneProviderEntries(missing, 'provider', 'active', { baseUrl: 'https://x.example', apiKey: 'k' }, keys),
    false,
  )
})

test('只留一份接口配置：密钥是面板旧占位名的 provider 只看地址也能删掉', () => {
  const data = {
    providers: {
      tokenapi: { baseUrl: 'https://tokenapi.happyelements.net', apiKey: 'sk-real' },
      codeg: { baseUrl: 'https://tokenapi.happyelements.net/v1', apiKey: 'AGENT_PANEL_API_KEY' },
      other: { baseUrl: 'https://y.example', apiKey: 'AGENT_PANEL_API_KEY' },
    },
  }
  const keys = { baseUrl: 'baseUrl', apiKey: 'apiKey' }
  assert.equal(
    pruneProviderEntries(
      data,
      'providers',
      'tokenapi',
      { baseUrl: 'https://tokenapi.happyelements.net', apiKey: 'sk-real' },
      keys,
    ),
    true,
  )
  // 别的接口的旧占位 provider 不动，用户可能还在用
  assert.deepEqual(Object.keys(data.providers), ['tokenapi', 'other'])
})

test('provider 的 models 只保留 API 里配的模型', () => {
  const data = { provider: { tokenapi: { models: { 'gpt-6.1-sol': {}, old: {}, 'gpt-5.6-sol': {} } } } }
  assert.equal(pruneModelEntries(data, 'provider.tokenapi.models', ['gpt-6.1-sol', 'gpt-5.6-sol']), true)
  assert.deepEqual(Object.keys(data.provider.tokenapi.models), ['gpt-6.1-sol', 'gpt-5.6-sol'])
  assert.equal(pruneModelEntries(data, 'provider.tokenapi.models', ['gpt-6.1-sol', 'gpt-5.6-sol']), false)
  // API 没配模型时不动，避免把配置删空
  const empty = { provider: { tokenapi: { models: { 'gpt-6.1-sol': {} } } } }
  assert.equal(pruneModelEntries(empty, 'provider.tokenapi.models', []), false)
})

test('写回思考强度：匹配到的模型按目录重写，不认识的保持原样', () => {
  const data = {
    provider: {
      tokenapi: {
        models: {
          'deepseek/deepseek-v4-flash': { reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
          'deepseek/deepseek-v4-flash-anthropic': {},
          'custom/unknown': {},
        },
      },
    },
  }
  const efforts = new Map([
    ['deepseek/deepseek-v4-flash', ['low', 'high', 'max']],
    ['deepseek/deepseek-v4-flash-anthropic', ['low', 'high', 'max']],
  ])
  const run = () => setModelEfforts(data, 'provider.tokenapi.models', 'reasoningEfforts', (m) => efforts.get(m))
  assert.equal(run(), true)
  assert.deepEqual(data.provider.tokenapi.models['deepseek/deepseek-v4-flash'].reasoningEfforts, ['low', 'high', 'max'])
  assert.deepEqual(data.provider.tokenapi.models['deepseek/deepseek-v4-flash-anthropic'], {
    reasoningEfforts: ['low', 'high', 'max'],
  })
  assert.deepEqual(data.provider.tokenapi.models['custom/unknown'], {})
  // 已经是目标值，第二次不用再改
  assert.equal(run(), false)
})

test('写回思考强度：Pi 的 models.json 是数组，写布尔 reasoning', () => {
  const data = {
    providers: {
      tokenapi: {
        models: [
          { id: 'gpt-6.1-sol' },
          { id: 'gpt-6.1-sol', name: 'custom', reasoning: true },
          { id: 'custom/unknown' },
        ],
      },
    },
  }
  const efforts = new Map([
    ['gpt-6.1-sol', ['low', 'medium', 'high', 'xhigh']],
    ['custom/unknown', []],
  ])
  const run = () =>
    setModelEfforts(data, 'providers.tokenapi.models', 'reasoning', (m) => (efforts.get(m)?.length ? true : undefined))
  assert.equal(run(), true)
  assert.deepEqual(data.providers.tokenapi.models[0], { id: 'gpt-6.1-sol', reasoning: true })
  // 已经有 reasoning 的项保留其他字段
  assert.deepEqual(data.providers.tokenapi.models[1], { id: 'gpt-6.1-sol', name: 'custom', reasoning: true })
  // 目录里没有强度（或没匹配到）的模型保持原样
  assert.deepEqual(data.providers.tokenapi.models[2], { id: 'custom/unknown' })
  assert.equal(run(), false)
})

test('写回上下文窗口：匹配到的模型按目录重写，不认识的保持原样', () => {
  const data = {
    provider: {
      tokenapi: {
        models: {
          'deepseek/deepseek-v4-flash': { contextWindow: 200000 },
          'deepseek/deepseek-v4-flash-anthropic': {},
          'custom/unknown': {},
        },
      },
    },
  }
  const windows = new Map([
    ['deepseek/deepseek-v4-flash', { context: 1000000 }],
    ['deepseek/deepseek-v4-flash-anthropic', { context: 1000000 }],
  ])
  const run = () =>
    setModelLimits(data, 'provider.tokenapi.models', { context: 'contextWindow' }, (m) => windows.get(m))
  assert.equal(run(), true)
  assert.equal(data.provider.tokenapi.models['deepseek/deepseek-v4-flash'].contextWindow, 1000000)
  assert.deepEqual(data.provider.tokenapi.models['deepseek/deepseek-v4-flash-anthropic'], { contextWindow: 1000000 })
  assert.deepEqual(data.provider.tokenapi.models['custom/unknown'], {})
  // 已经是目标值，第二次不用再改
  assert.equal(run(), false)
})

test('写回上下文窗口：Pi 的 models.json 是数组，同时写最大输出', () => {
  const data = {
    providers: {
      tokenapi: {
        models: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6.1-sol', name: 'custom' }, { id: 'custom/unknown' }],
      },
    },
  }
  const limits = new Map([
    ['gpt-6.1-sol', { context: 1000000, maxOutput: 128000 }],
    ['custom/unknown', undefined],
  ])
  const run = () =>
    setModelLimits(data, 'providers.tokenapi.models', { context: 'contextWindow', maxOutput: 'maxTokens' }, (m) =>
      limits.get(m),
    )
  assert.equal(run(), true)
  assert.deepEqual(data.providers.tokenapi.models[0], { id: 'gpt-6.1-sol', contextWindow: 1000000, maxTokens: 128000 })
  // 名字和已有的项保留，只补窗口
  assert.deepEqual(data.providers.tokenapi.models[1], {
    id: 'gpt-6.1-sol',
    name: 'custom',
    contextWindow: 1000000,
    maxTokens: 128000,
  })
  assert.deepEqual(data.providers.tokenapi.models[2], { id: 'custom/unknown' })
  assert.equal(run(), false)
})

test('写回图片能力：Pi 的 models.json 按目录写 input，没登记的模型不动', () => {
  const data = {
    providers: {
      tokenapi: {
        models: [
          { id: 'deepseek/deepseek-v4-flash' },
          { id: 'deepseek/deepseek-v4-flash', name: 'custom' },
          { id: 'custom/unknown' },
        ],
      },
    },
  }
  const inputs = new Map<string, string[] | undefined>([
    ['deepseek/deepseek-v4-flash', ['text', 'image']],
    ['custom/unknown', undefined],
  ])
  const run = () => setModelInput(data, 'providers.tokenapi.models', 'input', (m) => inputs.get(m))
  assert.equal(run(), true)
  // 不写 input 时 Pi 一律按不支持图片处理，截图会被换成占位文字
  assert.deepEqual(data.providers.tokenapi.models[0], { id: 'deepseek/deepseek-v4-flash', input: ['text', 'image'] })
  assert.deepEqual(data.providers.tokenapi.models[1], {
    id: 'deepseek/deepseek-v4-flash',
    name: 'custom',
    input: ['text', 'image'],
  })
  // 目录里没登记的模型不能被猜，否则会抹掉用户手写的能力声明
  assert.deepEqual(data.providers.tokenapi.models[2], { id: 'custom/unknown' })
  assert.equal(run(), false)
})

test('API 测试连接：成功返回模型，失败带状态和原因', async () => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/models') {
      res.end(JSON.stringify({ data: [{ id: 'm-2' }, { id: 'm-1' }] }))
      return
    }
    res.statusCode = 401
    res.end(JSON.stringify({ error: { message: 'bad key' } }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${port}`
  const api = { protocol: 'openai-chat' as const, apiKey: 'k', authHeader: 'x-api-key' as const }
  try {
    assert.deepEqual(await fetchApiModels({ ...api, baseUrl }), ['m-1', 'm-2'])
    await assert.rejects(() => fetchApiModels({ ...api, baseUrl: `${baseUrl}/bad` }), /401.*bad key/)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('API 探针：用选中的模型真的发一次请求，成功返回模型名', async () => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      // 只有列过的模型给回复，其他模型名按不存在回 404
      if (req.url !== '/v1/chat/completions' || body.model !== 'm-1') {
        res.statusCode = 404
        res.end(JSON.stringify({ error: { message: 'model not found' } }))
        return
      }
      res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${port}`
  const api = { protocol: 'openai-chat' as const, apiKey: 'k', authHeader: 'x-api-key' as const, baseUrl }
  try {
    assert.deepEqual(await probeApiModel({ ...api, model: 'm-1' }), { model: 'm-1' })
    // 模型不存在时把上游的状态码和原因原文带出来
    await assert.rejects(() => probeApiModel({ ...api, model: 'nope' }), /404.*model not found/)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('测试连接、测速：地址已经带 /v4、/v3、/v2 的（智谱、豆包、千帆）不再补 /v1，以前一定 404', async () => {
  const urls: string[] = []
  const server = createServer((req, res) => {
    urls.push(req.url!)
    req.resume()
    res.end('data: {"choices":[{"delta":{"content":"p"},"message":{"content":"p"}}]}\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  try {
    for (const at of ['/api/paas/v4', '/api/v3', '/v2']) {
      urls.length = 0
      const api = ApiConfig.parse({
        id: 'x',
        name: 'x',
        protocol: 'openai-chat',
        baseUrl: `http://127.0.0.1:${port}${at}`,
        apiKey: 'sk-xxxx',
        models: ['m'],
      })
      // 假接口回的是流，测试连接会说「不是模型回复」：这里只看请求发到了哪
      await probeApiModel({ ...api, model: 'm' }).catch(() => undefined)
      const rows = await speedTestApi(api, 'm')
      assert.deepEqual(
        rows.map((r) => r.error),
        [undefined, undefined],
      )
      assert.deepEqual([...new Set(urls)], [`${at}/chat/completions`])
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('API 探针：没填地址、没填密钥、没选模型时不发请求，直接说明原因', async () => {
  const base = { protocol: 'openai-chat' as const, authHeader: 'x-api-key' as const }
  await assert.rejects(() => probeApiModel({ ...base, name: '自定义 API', baseUrl: ' ', apiKey: 'k', model: 'm-1' }), {
    message: t('先填接口地址'),
  })
  await assert.rejects(() => probeApiModel({ ...base, baseUrl: 'https://x.example', apiKey: '  ', model: 'm-1' }), {
    message: t('先填密钥'),
  })
  // 本机的接口（Ollama）没有密钥也照测
  await assert.rejects(() => probeApiModel({ ...base, baseUrl: 'http://127.0.0.1:9', apiKey: '', model: 'm-1' }), {
    message: new RegExp(t('连不上接口：{error}', { error: '' })),
  })
  await assert.rejects(() => probeApiModel({ ...base, baseUrl: 'https://x.example', apiKey: 'k', model: '  ' }), {
    message: t('先选一个模型'),
  })
})

test('API 探针：401 带上游原因，200 但正文不是模型回复也算不通', async () => {
  // 上游回的正文只写一份（响应体和期望文案共用），期望文案按它用 t() 算，不写死中文
  const quotaErrorBody = JSON.stringify({ error: { message: 'quota exceeded' } })
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/v1/messages') {
      // bearer 方式给通，x-api-key 方式按密钥错回 401：两种认证头都真的发出去了
      if (String(req.headers.authorization ?? '').startsWith('Bearer ')) {
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'pong' }] }))
        return
      }
      res.statusCode = 401
      res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }))
      return
    }
    // 200 但只有错误对象：有的网关出错也回 200
    res.end(quotaErrorBody)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    assert.deepEqual(
      await probeApiModel({ protocol: 'anthropic', baseUrl, apiKey: 'k', authHeader: 'bearer', model: 'claude' }),
      { model: 'claude' },
    )
    await assert.rejects(
      () => probeApiModel({ protocol: 'anthropic', baseUrl, apiKey: 'k', authHeader: 'x-api-key', model: 'claude' }),
      /401.*invalid x-api-key/,
    )
    await assert.rejects(
      () =>
        probeApiModel({
          protocol: 'openai-chat',
          baseUrl: `${baseUrl}/weird`,
          apiKey: 'k',
          authHeader: 'x-api-key',
          model: 'm',
        }),
      { message: t('接口返回的内容不是模型回复：{detail}', { detail: quotaErrorBody }) },
    )
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('API 探针：一直不回、或先回了 200 正文迟迟不吐，都按超时报错，不当成「不是模型回复」', async () => {
  let headersFirst = false
  const server = createServer((_req, res) => {
    // 只给响应头不给正文：超时发生在读正文这一步
    if (headersFirst) res.writeHead(200, { 'content-type': 'application/json' }).flushHeaders()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const api = {
    protocol: 'openai-chat' as const,
    baseUrl: `http://127.0.0.1:${port}`,
    apiKey: 'k',
    authHeader: 'x-api-key' as const,
    model: 'slow-model',
  }
  const late = { message: t('模型 {model} 在 {seconds} 秒内没有响应', { model: 'slow-model', seconds: '0.2' }) }
  try {
    await assert.rejects(() => probeApiModel(api, 200), late)
    headersFirst = true
    await assert.rejects(() => probeApiModel(api, 200), late)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('API 探针：错误体里没有 message 时不输出 [object Object]', async () => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.statusCode = 400
    // 只给 type 不给 message 的错误体：常见于部分网关
    res.end(JSON.stringify({ error: { type: 'invalid_request_error' } }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  try {
    await assert.rejects(
      () =>
        probeApiModel({
          protocol: 'openai-chat',
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: 'k',
          authHeader: 'x-api-key',
          model: 'm',
        }),
      (e: Error) => !e.message.includes('[object Object]') && /400.*invalid_request_error/.test(e.message),
    )
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('API 测试连接：地址留空且没有厂家默认时先要求填地址', async () => {
  // 期望文案用 t() 算，不写死中文：CI 的 LANG 是英文，写死中文本机能过、CI 挂
  await assert.rejects(
    () =>
      fetchApiModels({
        name: '自定义 API',
        protocol: 'openai-chat',
        baseUrl: ' ',
        apiKey: 'k',
        authHeader: 'x-api-key',
      }),
    { message: t('先填接口地址') },
  )
})

test('余额查询：厂家没有余额接口、或没填密钥时直接说明原因，不发请求', async () => {
  const noBalance = { message: t('这个厂家不支持余额查询') }
  await assert.rejects(() => fetchApiBalance({ name: 'OpenAI', apiKey: 'sk-main' }), noBalance)
  await assert.rejects(() => fetchApiBalance({ name: '自定义 API', apiKey: 'sk-main' }), noBalance)
  await assert.rejects(() => fetchApiBalance({ name: 'DeepSeek', apiKey: '  ' }), { message: t('先填密钥') })
})

test('API 方式：执行时只认 API 里配的模型，其它模型换成第一个并补前缀', () => {
  const s = defaultSettings()
  s.apis = [
    ApiConfig.parse({
      id: 'a1',
      name: '接口',
      provider: 'p',
      protocol: 'openai-responses',
      baseUrl: 'https://x.example',
      apiKey: 'k',
      models: ['cc-1', 'cc-2'],
    }),
  ]
  s.clis.commandcode = CliSettings.parse({ authMode: 'api', apiId: 'a1' })
  assert.equal(agentRun({ cli: 'commandcode', model: 'cc-2' }, s).model, 'p/cc-2')
  assert.equal(agentRun({ cli: 'commandcode', model: 'old-model' }, s).model, 'p/cc-1')
  assert.equal(agentRun({ cli: 'commandcode', model: 'p/cc-2' }, s).model, 'p/cc-2')
  // 没选模型（对话 model 为空、也没设默认模型）：用 API 的第一个模型，和界面上标「默认」的那个一致。
  // 以前原样传空，CLI 启动时不带 --model，退回它内置的默认（Claude Code 是 claude-opus-5-5），第三方网关不认就报错
  assert.equal(agentRun({ cli: 'commandcode', model: '' }, s).model, 'p/cc-1')
})

test('API 方式：模型后缀按协议自动切换', () => {
  const s = defaultSettings()
  s.apis = [
    ApiConfig.parse({
      id: 'a2',
      name: '接口',
      provider: 'p',
      protocol: 'anthropic',
      baseUrl: 'https://x.example',
      apiKey: 'k',
      models: ['m-anthropic', 'm-responses'],
    }),
  ]
  s.clis.commandcode = CliSettings.parse({ authMode: 'api', apiId: 'a2' })
  assert.equal(agentRun({ cli: 'commandcode', model: 'm-responses' }, s).model, 'p/m-anthropic')
  assert.equal(agentRun({ cli: 'commandcode', model: 'm-anthropic' }, s).model, 'p/m-anthropic')
})

test('读取模型：DeepSeek 的 Anthropic 协议走厂家的 /models（Bearer），不打会回 404 的 /anthropic/v1/models', async () => {
  const real = globalThis.fetch
  const noProxy = process.env.NO_PROXY
  // 机器上设了代理环境变量时请求走代理，换掉的 fetch 就用不上了
  process.env.NO_PROXY = '*'
  const calls: { url: string; headers: Record<string, string> }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> })
    return new Response(JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }))
  }) as typeof fetch
  try {
    const models = await fetchApiModels({
      name: 'DeepSeek',
      protocol: 'anthropic',
      baseUrl: '',
      apiKey: 'sk-xxxx',
      authHeader: 'x-api-key',
    })
    assert.deepEqual(models, ['deepseek-flash', 'deepseek-v4-pro'])
    assert.equal(calls[0].url, 'https://api.deepseek.com/models')
    assert.equal(calls[0].headers.authorization, 'Bearer sk-xxxx')
  } finally {
    globalThis.fetch = real
    if (noProxy === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = noProxy
  }
})
