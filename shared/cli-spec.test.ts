/**
 * MCP 配置模板的占位符填充：内建地址、定义里的 vars，以及不能被误伤的部分（未知占位符、`${...}` 插值）；
 * 以及 Claude Code、Codex 从 JSON 配置编出来的启动参数。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CliSpec, McpSpec, mcpConfig, mcpExtras, packageIdentity } from './cli-spec.ts'
import { CLIS, getCli, type BuildOptions } from './clis.ts'
import { EN } from './locales/en.ts'

const spec = McpSpec.parse({
  args: ['-e', '{dir}/agent-panel-{name}.ts'],
  files: {
    '{dir}/x-{name}.ts':
      'const t = {stepTimeout}\nconst a = {attempts}\nconst s = `${what}等了`\nconst c = {constructor}\n',
  },
  vars: { stepTimeout: 4000, attempts: 2 },
})

test('mcpConfig：内建占位符和 vars 一起填，未知占位符和 ${} 插值原样保留', () => {
  const out = mcpConfig(spec, 'panel', 'http://127.0.0.1:1/mcp', '/run')
  assert.deepEqual(out.args, ['-e', '/run/agent-panel-panel.ts'])
  assert.deepEqual(out.files, [
    {
      path: '/run/x-panel.ts',
      content: 'const t = 4000\nconst a = 2\nconst s = `${what}等了`\nconst c = {constructor}\n',
    },
  ])
})

test('mcpConfig：调用方覆盖 vars 只影响这一次，定义里的生产值不变', () => {
  const out = mcpConfig(spec, 'panel', 'http://x/mcp', '/d', { stepTimeout: 300 })
  assert.match(String(out.files[0].content), /const t = 300\n/)
  assert.match(String(out.files[0].content), /const a = 2\n/)
  assert.equal(spec.vars.stepTimeout, 4000)
})

test('mcpConfig：${} 里的名字即使和 vars 同名也不替换（模板里是 TS 插值）', () => {
  const s = McpSpec.parse({ files: { 'a.ts': '`${what}等了`' }, vars: { what: '坏了' } })
  assert.equal(mcpConfig(s, 'n', 'u').files[0].content, '`${what}等了`')
})

test('mcpConfig：内建占位符不会被 vars 顶掉', () => {
  const s = McpSpec.parse({ files: { 'a.ts': '{name}-{url}-{dir}' }, vars: { name: 'x', url: 'y', dir: 'z' } })
  assert.equal(mcpConfig(s, 'panel', 'http://u', '/d').files[0].content, 'panel-http://u-/d')
})

test('mcpConfig：${} 里的内建占位符也不替换（模板里是 TS 插值）', () => {
  const s = McpSpec.parse({ files: { 'a.ts': '`${name}`{name}`${dir}`' } })
  assert.equal(mcpConfig(s, 'panel', 'http://u', '/d').files[0].content, '`${name}`panel`${dir}`')
})

test('mcpExtras：开关打开时才注入额外的扩展文件和参数，关着时一个都不写', () => {
  const s = McpSpec.parse({
    extras: [
      {
        option: 'extra',
        args: ['-e', '{dir}/extra-{name}.ts'],
        files: { '{dir}/extra-{name}.ts': 'const base = {url}' },
      },
    ],
  })
  // 没传 options（例如 UI 设计那一轮）当关着：不加参数，也不写文件
  assert.deepEqual(mcpExtras(s, 'panel', 'http://u/mcp', '/d'), { args: [], files: [] })
  assert.deepEqual(mcpExtras(s, 'panel', 'http://u/mcp', '/d', { extra: false }), { args: [], files: [] })
  assert.deepEqual(mcpExtras(s, 'panel', 'http://u/mcp', '/d', { extra: true }), {
    args: ['-e', '/d/extra-panel.ts'],
    files: [{ path: '/d/extra-panel.ts', content: 'const base = http://u/mcp' }],
  })
})

test('Claude Code、Codex 的配置：权限映射、只留配置类额外参数、分叉截点、角色说明按是否写成文件选参数', () => {
  const o = (x: Partial<BuildOptions>): BuildOptions => ({ model: '', permission: '', extraArgs: [], ...x })
  const codex = getCli('codex')!
  const c = codex.buildArgs(
    o({ permission: 'danger-full-access', systemPrompt: '说明', extraArgs: ['--foo', 'x', '-c', 'k=v', '--enable=f'] }),
  )
  assert.ok(c.includes('sandbox_mode="danger-full-access"') && c.includes('approval_policy="never"'))
  // app-server 只认配置类参数：设置里按 codex exec 写的其他参数丢掉；角色说明走协议，不加参数
  assert.deepEqual(c.slice(-3), ['-c', 'k=v', '--enable=f'])
  assert.ok(!c.includes('--foo') && !c.includes('说明'))
  assert.ok(codex.buildArgs(o({})).includes('sandbox_mode="workspace-write"'))
  assert.ok(codex.buildArgs(o({ permission: 'read-only' })).includes('approval_policy="on-request"'))
  // 关掉自带子 Agent：老开关管不着 gpt-5.6 以后的模型，要再写一项配置；认不得这一项的老版本不写，写了起不来
  const agents = (cliVersion: string) =>
    codex.buildArgs(o({ cliVersion, options: { noBuiltinAgents: true } })).filter((x) => /agent/.test(x))
  assert.deepEqual(agents('codex-cli 0.179.0'), ['multi_agent', 'agents.enabled=false'])
  assert.deepEqual(agents('codex-cli 0.129.0'), ['multi_agent'])

  const claude = getCli('claude')!
  const a = claude.buildArgs(
    o({ resume: 's1', fork: { end: 'u9' }, systemPrompt: '/tmp/p.md', systemPromptFile: true }),
  )
  assert.deepEqual(a.slice(a.indexOf('--resume'), a.indexOf('--resume') + 5), [
    '--resume',
    's1',
    '--fork-session',
    '--resume-session-at',
    'u9',
  ])
  assert.ok(a.includes('--append-system-prompt-file') && !a.includes('--append-system-prompt'))
  const b = claude.buildArgs(o({ systemPrompt: '短说明', permission: 'bypassPermissions', noEdit: true }))
  assert.equal(b[b.indexOf('--append-system-prompt') + 1], '短说明')
  // 跳过确认时也要保留提问通道；还没开独立分支时连改文件的工具一起关掉
  assert.ok(b.includes('--dangerously-skip-permissions') && b.includes('--permission-prompt-tool'))
  // 关掉的工具按条件分成几组 --disallowedTools（Claude Code 的可变参数选项重复写会合并）
  const disallowed = (args: string[]) =>
    args.flatMap((x, i) => (x === '--disallowedTools' ? args[i + 1].split(',') : []))
  const noEdit = disallowed(b)
  for (const x of ['Task', 'Agent', 'Monitor', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
    assert.ok(noEdit.includes(x), x)
  // 和面板机制重复的内置工具不管哪种对话都关；编辑 ipynb、只读规划要退出时用的工具留着
  const d = claude.buildArgs(o({}))
  const off = disallowed(d)
  for (const x of [
    'Workflow',
    'SendMessage',
    'EnterWorktree',
    'EnterPlanMode',
    'CronCreate',
    'ScheduleWakeup',
    'ReportFindings',
  ])
    assert.ok(off.includes(x) && noEdit.includes(x), x)
  for (const x of ['NotebookEdit', 'Edit', 'ExitPlanMode', 'AskUserQuestion', 'ToolSearch'])
    assert.ok(!off.includes(x), x)
  // 面板不自己做联网搜索：Claude Code 自带的搜索、打开网页不管哪种对话都得留着
  for (const x of ['WebSearch', 'WebFetch']) assert.ok(!off.includes(x) && !noEdit.includes(x), x)
  // 全能对话（shared/parent-modes 的 nativeAgents）保留 Claude Code 自带的子代理，别的照常关
  const native = disallowed(claude.buildArgs(o({ nativeAgents: true })))
  assert.ok(!native.includes('Task') && !native.includes('Agent') && native.includes('Workflow'))
  assert.ok(off.includes('Task') && off.includes('Agent'))
  // 对话名同步给 Claude Code（--name，2.1.332 起才认）：老版本不带，读不到版本时照带
  const named = (cliVersion?: string) => claude.buildArgs(o({ title: '修导出按钮', cliVersion }))
  assert.equal(named('2.1.332')[named('2.1.332').indexOf('--name') + 1], '修导出按钮')
  assert.ok(!named('2.1.100').includes('--name'))
  // 起标题这类只要文字的小活：关掉全部工具（空字符串不能被拼参数时丢掉）、换极简系统提示；
  // 不用 --bare（不读 OAuth，订阅账号登录不上）。平时不带
  const lite = claude.buildArgs(o({ textOnly: true }))
  assert.equal(lite[lite.indexOf('--tools') + 1], '')
  assert.match(lite[lite.indexOf('--system-prompt') + 1], /plain text/)
  assert.ok(!lite.includes('--bare') && !d.includes('--tools') && !d.includes('--system-prompt'))
})

test('旧对话拿到新规则：Claude Code 每次启动重拼系统提示词；只有定死在第一轮的 CLI（Codex）由面板补', () => {
  const claude = getCli('claude')!
  const snapshot = (cliVersion?: string) => {
    const a = claude.buildArgs({ model: '', permission: '', extraArgs: [], resume: 's1', cliVersion })
    return a.includes('--system-prompt-snapshot') ? a[a.indexOf('--system-prompt-snapshot') + 1] : undefined
  }
  // 2.1.257 才有这个参数，更早的版本传了启动就报 unknown option（它们本来就每次重拼）；读不出版本时照传。
  // 2.1.265 起默认就记进会话：门槛写高了，中间几版的旧对话一直按旧规则做
  assert.equal(snapshot('2.1.252'), undefined)
  assert.equal(snapshot('2.1.257'), 'off')
  assert.equal(snapshot('2.1.265'), 'off')
  assert.equal(snapshot(), 'off')
  // 补发只给系统提示词改不了的：别的 CLI 误标了会每次改角色都多发一份
  assert.deepEqual(
    CLIS.filter((c) => c.systemPromptPinned).map((c) => c.id),
    ['codex'],
  )
})

test('Claude Code 严格隔离：开关开着才加 --setting-sources project,local（不读 ~/.claude 下用户那一层），默认不加', () => {
  const claude = getCli('claude')!
  const args = (on: boolean) =>
    claude.buildArgs({ model: '', permission: '', extraArgs: [], options: { strictIsolation: on } })
  assert.equal(args(true)[args(true).indexOf('--setting-sources') + 1], 'project,local')
  assert.ok(!args(false).includes('--setting-sources'))
  assert.equal(claude.options?.find((x) => x.id === 'strictIsolation')?.default, false)
})

test('Claude Code 思考过程：默认要摘要；关思考、选不显示、本机版本太老时都不传 --thinking-display', () => {
  const claude = getCli('claude')!
  const opt = (x: Partial<BuildOptions>, display = 'summarized'): BuildOptions => ({
    model: '',
    permission: '',
    extraArgs: [],
    options: { thinkingDisplay: display },
    ...x,
  })
  const at = (a: string[]) => (a.includes('--thinking-display') ? a[a.indexOf('--thinking-display') + 1] : undefined)
  // -p 加 stream-json 时不传就拿不到思考内容（只有空的 thinking 块）
  assert.equal(at(claude.buildArgs(opt({ effort: 'high' }))), 'summarized')
  assert.equal(at(claude.buildArgs(opt({}))), 'summarized')
  assert.equal(at(claude.buildArgs(opt({ effort: 'high' }, 'omitted'))), 'omitted')
  // 关思考时带 display 接口会报错
  assert.equal(at(claude.buildArgs(opt({ effort: 'off' }))), undefined)
  // 2.1.94 之前没有这个参数，传了启动即报 unknown option；读不出版本时照传
  assert.equal(at(claude.buildArgs(opt({ effort: 'high', cliVersion: '2.1.93' }))), undefined)
  assert.equal(at(claude.buildArgs(opt({ effort: 'high', cliVersion: '2.1.94' }))), 'summarized')
  assert.equal(at(claude.buildArgs(opt({ effort: 'high', cliVersion: '' }))), 'summarized')
})

test('插件来源去掉版本号再比：装的是带版本的、带 ref 的，也认得是推荐里的那一个', () => {
  assert.equal(packageIdentity('npm:pi-web-access@0.46.0'), 'npm:pi-web-access')
  assert.equal(packageIdentity('npm:pi-web-access'), 'npm:pi-web-access')
  // 作用域包名自己带 @，只去掉名字后面的版本
  assert.equal(packageIdentity('npm:@narumitw/pi-lsp@^0.49'), 'npm:@narumitw/pi-lsp')
  assert.equal(packageIdentity('npm:@narumitw/pi-lsp'), 'npm:@narumitw/pi-lsp')
  assert.equal(packageIdentity('git:github.com/x/y@v1'), 'git:github.com/x/y')
  assert.equal(packageIdentity('https://github.com/x/y.git'), 'git:github.com/x/y')
  assert.notEqual(packageIdentity('npm:pi-web-search'), packageIdentity('npm:pi-web-access'))
  // 本机目录原样比
  assert.equal(packageIdentity('../local-pkg'), '../local-pkg')
})

test('推荐的插件：Pi 第一项是联网搜索插件；每个 CLI 推荐里的文案、默认环境变量的中文名、设置里的开关都有英文', () => {
  const pi = getCli('pi')!
  assert.equal(pi.packages?.recommended[0]?.source, 'npm:pi-web-access', '面板不自己做联网搜索，Pi 靠插件联网')
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'clis')
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const spec = CliSpec.parse(JSON.parse(readFileSync(path.join(dir, f), 'utf8')))
    const en = spec.i18n.en ?? {}
    for (const r of spec.packages?.recommended ?? []) {
      assert.match(r.source, /^(npm|git):/, `${f}：推荐的 ${r.source} 要写 npm: 或 git: 来源`)
      for (const text of [r.name, r.desc, r.note].filter(Boolean)) assert.ok(en[text], `${f}：「${text}」没有英文`)
    }
    // 设置页「默认环境变量」只显示中文名，变量名放问号里：env 里每个键都要有一条
    for (const key of Object.keys(spec.env)) {
      const note = spec.envNotes[key]
      assert.ok(note?.label, `${f}：env.${key} 要在 envNotes 里写中文名和说明`)
      for (const text of [note.label, note.hint].filter(Boolean)) assert.ok(en[text], `${f}：「${text}」没有英文`)
    }
    // 设置里的开关和下拉选项：typecheck 的漏翻检查只看代码里的 t()，看不到 JSON 里的
    for (const o of spec.options)
      for (const text of [o.label, o.desc, o.hint, ...o.choices.map((c) => c.label)])
        if (/\p{Script=Han}/u.test(text)) assert.ok(en[text] ?? EN[text], `${f}：「${text}」没有英文`)
  }
})

test('Codex 的 API 方式：思考摘要用新版认的 model_reasoning_summary', () => {
  // 0.167 起 model_supports_reasoning_summaries 不认了，每轮都报「session-flags ... is ignored」
  const api = getCli('codex')!.auth!.api!
  assert.deepEqual(api.thinkArgs, ['-c', 'model_reasoning_summary=auto'])
})

test('CLI 定义：用量事件报了缓存的，必须写明 addInput 含不含缓存（inputExcludesCache），不让解析器去猜', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'clis')
  const missing: string[] = []
  const walk = (node: unknown, file: string) => {
    if (Array.isArray(node)) return node.forEach((x) => walk(x, file))
    if (!node || typeof node !== 'object') return
    const o = node as Record<string, unknown>
    if (
      o.type === 'usage' &&
      ('addCacheRead' in o || 'addCacheWrite' in o) &&
      typeof o.inputExcludesCache !== 'boolean'
    )
      missing.push(`${file}: ${JSON.stringify(o).slice(0, 80)}`)
    Object.values(o).forEach((x) => walk(x, file))
  }
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')))
    walk(JSON.parse(readFileSync(path.join(dir, f), 'utf8')), f)
  assert.deepEqual(missing, [])
})
