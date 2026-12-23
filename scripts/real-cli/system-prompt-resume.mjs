/**
 * 用真实 CLI + 本地假接口（echo-model.mjs，不花钱、不登录）核对 ADR 0015 决策 3：旧对话拿到新规则。
 * 起真的面板服务，一句句发消息，看 CLI 发给模型的请求：
 *   1. 什么都没改：两轮的系统提示词（和工具定义）逐字节相同，消息里没有补发的规则；
 *   2. 点名一个技能：系统提示词不变，说明在这一轮的消息里；
 *   3. 改了角色再说一句：Claude Code、Pi 的系统提示词换成新的；Codex 的还是第一轮那份，变了的那一段补在消息里，只补一次；
 *   4. 页面开着、进程留着等下一句时改了角色：下一句同样按新的做；
 *   5. MCP 工具的说明改了：下一轮的工具定义就是新的（Claude Code、Codex）；
 *   6. 角色改了又改回去，同时撤回到两次之间：照样按现在的角色做。
 * CLI 升级后系统提示词怎么续接可能变（Claude Code 2.1.265 改过一次），换版本时跑一遍。
 *
 * 不进 CI（要装真 CLI）。用法：
 *   node scripts/real-cli/system-prompt-resume.mjs claude codex pi     # 不写就跑找得到的
 *   CODEX_BIN=/tmp/codex/…/bin/codex node scripts/real-cli/system-prompt-resume.mjs codex
 * 二进制用 CLAUDE_BIN / CODEX_BIN / PI_BIN 指定，不写就用 PATH 里的。没装 Codex 时取到临时目录，不用全局装：
 *   mkdir -p /tmp/codex && cd /tmp/codex && npm pack @openai/codex@0.179.0-linux-x64 && tar xzf *.tgz
 *   二进制在 package/vendor/x86_64-unknown-linux-musl/bin/codex
 *
 * 每个 CLI 都在干净的环境里跑（只留 PATH 和上面三个变量，用户目录是临时的，key 是假的），
 * 不会用到这台机器上的登录、key 和真实接口。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 各个 CLI 的差别：请求里系统提示词、工具、历史消息在哪，改了角色后新的该出现在哪 */
const messagesApi = {
  protocol: 'anthropic',
  system: (b) => JSON.stringify(b.system),
  // Claude Code、Pi 每次启动按新传的系统提示词来
  pinned: false,
}
const KINDS = {
  claude: {
    ...messagesApi,
    bin: process.env.CLAUDE_BIN || 'claude',
    model: 'mock-sonnet',
    mcpArgs: (o) => ['--mcp-config', o.config],
  },
  pi: {
    ...messagesApi,
    bin: process.env.PI_BIN || 'pi',
    model: 'mock-sonnet',
    options: { offline: true, codemode: false },
  },
  codex: {
    protocol: 'openai-responses',
    bin: process.env.CODEX_BIN || 'codex',
    model: 'mock-gpt',
    // 面板传的 developerInstructions 在开头那几条 developer 消息里。中途的 developer 消息是 Codex 自己追加的
    // （例如这一轮多带了技能），接在历史后面、不动前面的缓存，不算系统提示词
    system: (b) => {
      const first = b.input.findIndex((m) => m.role === 'user')
      return JSON.stringify([b.instructions, b.input.slice(0, first).map((m) => [m.role, m.content])])
    },
    pinned: true,
    mcpArgs: (o) => [
      '-c',
      `mcp_servers.demo.command=${JSON.stringify(process.execPath)}`,
      '-c',
      `mcp_servers.demo.args=${JSON.stringify([o.script])}`,
    ],
  },
}
const versionOf = (bin) => {
  try {
    return execFileSync(bin, ['--version'], { stdio: 'pipe' }).toString().trim()
  } catch {
    return ''
  }
}

// 外层：每个 CLI 用干净的环境单独起一个自己（runShard 一个进程只跑一次）
if (!process.env.REAL_CLI_KIND) {
  const asked = process.argv.slice(2)
  const wanted = asked.length ? asked : Object.keys(KINDS).filter((k) => versionOf(KINDS[k].bin))
  const bad = wanted.filter((k) => !KINDS[k] || !versionOf(KINDS[k].bin))
  if (bad.length || !wanted.length) {
    console.error(
      `跑不了 ${bad.join('、') || '（一个 CLI 都没找到）'}：用 CLAUDE_BIN / CODEX_BIN / PI_BIN 指定程序，写法见文件开头`,
    )
    process.exit(1)
  }
  let failed = 0
  for (const kind of wanted) {
    const home = mkdtempSync(path.join(tmpdir(), 'real-cli-home-'))
    const keep = ['PATH', 'CLAUDE_BIN', 'CODEX_BIN', 'PI_BIN'].filter((k) => process.env[k])
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: {
        ...Object.fromEntries(keep.map((k) => [k, process.env[k]])),
        HOME: home,
        USERPROFILE: home,
        REAL_CLI_KIND: kind,
      },
      stdio: 'inherit',
    })
    rmSync(home, { recursive: true, force: true })
    if (r.status) failed++
  }
  process.exit(failed ? 1 : 0)
}

const PATCH = '以下替换之前的同名规则'
const count = (s, x) => s.split(x).length - 1

/** 两段长文字从哪里开始不同，各取一小截：整份打出来有几万字 */
const firstDiff = (now, was) => {
  const [a, b] = [[...now], [...was]]
  const at = Math.max(
    0,
    a.findIndex((c, i) => c !== b[i]),
  )
  const cut = (x) => `…${x.slice(Math.max(0, at - 80), at + 220).join('')}`
  return `  现在：${cut(a)}\n  之前：${cut(b)}`
}
const same = (now, was, why) => now === was || assert.fail(`${why}\n${firstDiff(now, was)}`)

/** 工具定义（JSON 文本）一样；不一样时说是哪几个工具、从哪里开始不同 */
const sameTools = (now, was, why) => {
  if (now === was) return
  const [a, b] = [now, was].map((x) => new Map(JSON.parse(x).map((t) => [t.name ?? t.type, JSON.stringify(t)])))
  const diff = [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => a.get(k) !== b.get(k))
    .map((k) => `${k}\n${firstDiff(a.get(k) ?? '（没有）', b.get(k) ?? '（没有）')}`)
  assert.fail(`${why}；不同的：${diff.join('\n') || '只是顺序变了'}`)
}

const { runShard } = await import('../e2e/harness.mjs')
const { startEchoModel } = await import('./echo-model.mjs')
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 10)
const kind = process.env.REAL_CLI_KIND
const cli = KINDS[kind]

await runShard(
  `真实 ${kind} ${versionOf(cli.bin)}：旧对话拿到新规则`,
  async (api) => {
    const { call, waitFor, step, onExit, projectDir, dataDir, tmp } = api
    const modelLog = path.join(tmp, 'model.jsonl')
    const mock = await startEchoModel({ log: modelLog })
    onExit(mock.close)
    const requests = () =>
      existsSync(modelLog)
        ? readFileSync(modelLog, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l).body)
        : []

    // 一个会改说明的 MCP 服务：定义从文件读，改文件就等于「装了新版」
    const mcpSpec = path.join(tmp, 'mcp-tool.json')
    const mcpDesc = (text) => writeFileSync(mcpSpec, JSON.stringify({ description: text }))
    mcpDesc('MCP_V1')
    const mcpFile = path.join(tmp, 'mcp.mjs')
    writeFileSync(
      mcpFile,
      `import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n')
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l)
  if (m.id === undefined) return
  const tools = [{ name: 'demo', inputSchema: { type: 'object', properties: {} }, ...JSON.parse(readFileSync(${JSON.stringify(mcpSpec)}, 'utf8')) }]
  const init = { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } }
  out({ id: m.id, result: m.method === 'initialize' ? init : m.method === 'tools/list' ? { tools } : {} })
})
`,
    )
    const mcpConfig = path.join(tmp, 'mcp.json')
    writeFileSync(
      mcpConfig,
      JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [mcpFile], env: {} } } }),
    )

    await call('PUT', '/settings', {
      stepTimeoutMinutes: 5,
      defaultCli: kind,
      apis: [
        {
          id: 'mock',
          name: 'Mock',
          provider: 'mock',
          protocol: cli.protocol,
          baseUrl: `http://127.0.0.1:${mock.port}`,
          apiKey: 'sk-mock',
          models: [cli.model],
        },
      ],
      clis: {
        [kind]: {
          enabled: true,
          command: cli.bin,
          defaultModel: cli.model,
          authMode: 'api',
          apiId: 'mock',
          options: cli.options ?? {},
          extraArgs: cli.mcpArgs?.({ config: mcpConfig, script: mcpFile }) ?? [],
        },
      },
    })
    // 服务启动后还在后台装自带角色，它们的名单写在 spawn_agents 的说明里：等名单不再变，免得第二轮的工具定义真的变了
    let roles = -1
    await waitFor(
      async () => {
        const was = roles
        roles = (await call('GET', '/agents')).length
        if (was === roles && roles > 0) return true
        await new Promise((r) => setTimeout(r, 500))
        return false
      },
      { timeout: 30000, label: '自带角色装好' },
    )
    const role = (instructions) => ({
      name: '核对',
      cli: kind,
      description: '',
      model: '',
      icon: 'bot',
      categoryId: '',
      instructions,
      extraArgs: [],
      enabled: true,
    })
    const agent = await call('POST', '/agents', role('ROLE_V1 按甲做法做事。'))
    const setRole = (text) => call('PUT', `/agents/${agent.id}`, { ...agent, ...role(text) })
    const wf = await call('POST', '/workflows', {
      name: '单步',
      description: '',
      mainAgentId: agent.id,
      members: [],
      flows: [
        {
          id: 'main',
          name: '主流程',
          nodes: [{ id: 'n1', title: '做', agentId: '', instructions: '做。', x: 0, y: 0 }],
          edges: [
            { id: 'e1', from: 'start', to: 'n1' },
            { id: 'e2', from: 'n1', to: 'end' },
          ],
        },
      ],
      entryFlowId: 'main',
      document: '',
    })
    const project = await call('POST', '/projects', {
      name: '示例',
      description: '',
      path: projectDir,
      categoryId: '',
      workflowId: wf.id,
    })

    /** 发一句话，等这一轮跑完，返回这一轮对话自己的那次请求（起标题这类辅助请求没带工具，不算） */
    let id = ''
    let n = 0
    // 页面开着时进程不退出，停在等下一句上才算回复完；没开时等进程结束
    let kept = false
    const settled = () =>
      waitFor(
        async () => {
          const t = await call('GET', `/tasks/${id}`)
          return kept ? t.awaitingUser : t.status !== 'running'
        },
        { timeout: 60000, label: kept ? '停在等下一句' : '这一轮结束' },
      )
    const watch = (active) => {
      kept = active
      return call('POST', `/tasks/${id}/presence`, { viewerId: 'real', active })
    }
    // 起过几次 CLI 进程：看得出保活的进程是接着用还是重开了
    const starts = () =>
      count(readFileSync(path.join(dataDir, 'tasks/projects', project.id, `${id}.log`), 'utf8'), '对话的 CLI 进程启动')
    const say = async (text) => {
      const mark = `第${++n}句`
      const prompt = `${mark}：${text}`
      if (id) await call('POST', `/tasks/${id}/messages`, { text: prompt })
      else id = (await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: agent.id, prompt })).id
      const body = await waitFor(
        () => requests().find((b) => b.tools?.length && JSON.stringify(b.messages ?? b.input).includes(mark)),
        { timeout: 60000, label: `「${mark}」那一轮的请求` },
      ).catch(async (e) => {
        const x = await call('GET', `/tasks/${id}`)
        console.error(JSON.stringify(x.messages.map((m) => [m.role, m.text?.slice(0, 300), m.alert?.detail])))
        throw e
      })
      await settled()
      const history = body.messages ?? body.input
      return {
        system: cli.system(body),
        tools: JSON.stringify(body.tools),
        history,
        // 这一轮交给模型的用户消息（最后一条）
        last: JSON.stringify(history.filter((m) => m.role === 'user').slice(-1)),
        all: JSON.stringify(history),
      }
    }
    // 上一轮发过的历史原样还在开头：缓存按前缀匹配，中间改一个字后面全部重算。
    // 只有一段文字的消息，带缓存标记时写成数组、不带时写成字符串，是同一个内容
    const keepsPrefix = (now, was, why) => {
      const text = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c)
      const plain = (m) =>
        JSON.stringify([m.role, m.type, text(m.content)], (k, v) => (k === 'cache_control' ? undefined : v))
      const at = was.history.findIndex((m, i) => plain(m) !== plain(now.history[i] ?? {}))
      if (at < 0) return
      const [a, b] = [plain(now.history[at] ?? {}), plain(was.history[at])]
      assert.fail(`${why}：第 ${at + 1} 条历史变了\n${firstDiff(a, b)}`)
    }

    const one = await say('先看看')
    assert.match(one.system, /ROLE_V1/, '角色在系统提示词里')
    const two = await say('接着看')
    same(two.system, one.system, '没改东西：系统提示词应该逐字节相同')
    sameTools(two.tools, one.tools, '没改东西：工具定义应该逐字节相同')
    assert.equal(count(two.all, PATCH), 0, '没改东西：不补发')
    assert.equal(count(two.last, 'ROLE_V1'), 0)
    keepsPrefix(two, one, '没改东西')
    step(`没改东西：两轮系统提示词都是 ${hash(one.system)}，工具定义都是 ${hash(one.tools)}，消息里没有补发`)

    const named = await say('按技能 brainstorming 想三个方案')
    same(named.system, one.system, '点名技能：系统提示词应该不变')
    sameTools(named.tools, one.tools, '点名技能：工具定义应该不变')
    keepsPrefix(named, two, '点名技能')
    assert.match(named.last, /用户点名的技能 `brainstorming`/)
    step('点名技能：说明在这一轮的消息里，系统提示词和工具定义没变')

    await setRole('ROLE_V2 按乙做法做事。')
    const changed = await say('改了角色，接着做')
    const check = (r, now, old, patches) => {
      if (cli.pinned) {
        same(r.system, one.system, '系统提示词定死在第一轮')
        assert.equal(count(r.all, PATCH), patches, '补发的次数')
        return
      }
      assert.ok(r.system.includes(now) && !r.system.includes(old), '系统提示词换成新的')
      assert.equal(count(r.all, PATCH) + count(r.all, now), 0, '不往消息里补')
    }
    check(changed, 'ROLE_V2', 'ROLE_V1', 1)
    if (cli.pinned) {
      assert.match(changed.last, /ROLE_V2/)
      assert.doesNotMatch(changed.last, /ROLE_V1/, '只补变了的那一段')
    }
    const again = await say('再来一句')
    check(again, 'ROLE_V2', 'ROLE_V1', 1)
    if (!cli.pinned) same(again.system, changed.system, '改完之后又稳定下来')
    assert.doesNotMatch(again.last, /ROLE_V2/, '补过不再补')
    step(`改了角色后续接：${cli.pinned ? '变了的那段补在消息里，只补一次' : '系统提示词换成新的，消息里不补'}`)

    // 页面开着：回复完进程留着等下一句，这时改角色
    await watch(true)
    check(await say('页面开着'), 'ROLE_V2', 'ROLE_V1', 1)
    const before = starts()
    check(await say('还是原来的角色'), 'ROLE_V2', 'ROLE_V1', 1)
    assert.equal(starts(), before, '没改东西：接着用等着的进程')
    await setRole('ROLE_V3 按丙做法做事。')
    const live = await say('进程等着的时候改了角色')
    check(live, 'ROLE_V3', 'ROLE_V2', 2)
    if (cli.pinned) assert.match(live.last, /ROLE_V3/)
    assert.equal(starts(), before + 1, '改了角色：重开进程')
    step('进程留着等下一句：没改东西接着用，改了角色就重开、按新的做')

    if (cli.mcpArgs) {
      assert.match(live.tools, /MCP_V1/)
      await watch(false)
      await settled()
      mcpDesc('MCP_V2')
      const tool = await say('MCP 工具更新了')
      assert.match(tool.tools, /MCP_V2/)
      assert.doesNotMatch(tool.tools, /MCP_V1/)
      same(tool.system, live.system, '系统提示词没跟着变')
      step('MCP 工具的说明改了：下一轮的工具定义就是新的')
    }

    // 改了又改回去，同时撤回到两次之间：留下的历史里最近一次说的是改过的那版
    await watch(false)
    await settled()
    await setRole('ROLE_V4 按丁做法做事。')
    await say('试试新角色')
    await say('不满意')
    await setRole('ROLE_V3 按丙做法做事。')
    const cut = (await call('GET', `/tasks/${id}`)).messages.filter((m) => m.role === 'user' && !m.step).at(-1)
    await call('POST', `/tasks/${id}/rewind`, { messageId: cut.id })
    const back = await say('撤回后重说')
    assert.ok(!back.all.includes('不满意'), '撤回的那句不在了')
    assert.ok(!back.all.includes('之前的对话'), '分叉原来的会话，不是新开一个')
    if (cli.pinned) {
      same(back.system, live.system, '分叉后还是第一轮那份系统提示词')
      assert.match(back.last, /ROLE_V3/)
    } else assert.ok(back.system.includes('ROLE_V3') && !back.all.includes(PATCH), '系统提示词换回来，消息里不补')
    assert.doesNotMatch((await say('接着')).last, /ROLE_V3/, '只补一次')
    step('改回原来的角色并撤回：按现在的角色做')
  },
  // 真 CLI 冷启动比假的慢：别按测试用的 2 秒判「没有响应」
  { env: { AGENT_PANEL_NO_RESPONSE_MS: '60000' } },
)
