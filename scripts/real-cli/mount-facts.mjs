/**
 * 「挂载到 Agent」（ADR 0113）靠的那几件上游行为，用真 CLI 把挂载、面板外用、面板里用、卸下走一遍（facts.mjs 的一组）。
 * 单测核的是面板写进配置里的字对不对，这里核的是 CLI 认不认：模型那边有没有真的看到约定、技能和工具，
 * 面板自己起的时候是不是只有一份，卸下以后用户的文件是不是一个字节都没变
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { binOf, count, toolsOf } from './harness.mjs'

/** 约定正文里的记号：面板外该读到一次，面板里一次都不该读到（面板带的是它自己那套规则） */
const RULES = 'MOUNT_RULES_MARK'
/** 面板外发的那句话：假接口靠它认出这次请求不是面板发的 */
export const OUTSIDE = 'OUTSIDE_THE_PANEL'
/** 工具的返回是算出来的，分得清「调通了」和「只是名字出现过」 */
const PONG = 'PROBE_42'
/** 面板写进去的东西的样子；临时目录名是 agent-panel-e2e-…，不算 */
const TRACE = /agent-panel[:/]/
const SERVER = 'probe'
const TOOL = 'probe_ping'

/** 直接起它时怎么连到假接口：命令行参数和环境变量 */
export const TO_MODEL = {
  claude: ({ port, model }) => ({
    args: ['--model', model],
    env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-mock' },
  }),
  codex: ({ port, model }) => ({
    args: [
      ...['-c', 'model_provider="mock"', '-c', `model="${model}"`, '-c'],
      `model_providers.mock={name="mock",base_url="http://127.0.0.1:${port}",env_key="MOCK_KEY",wire_api="responses"}`,
    ],
    env: { MOCK_KEY: 'sk-mock' },
  }),
}
/** 不经面板、不开界面说一句：claude -p、codex exec */
export const ONE_SHOT = {
  claude: (at) => ({ ...TO_MODEL.claude(at), args: ['-p', at.text, ...TO_MODEL.claude(at).args] }),
  codex: (at) => ({
    ...TO_MODEL.codex(at),
    args: ['exec', '--skip-git-repo-check', ...TO_MODEL.codex(at).args, at.text],
  }),
}

/** 用户自己加的 MCP 服务：标准输入输出、一个工具 */
const probeServer = `import { createInterface } from 'node:readline'
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
const tool = { name: '${TOOL}', description: 'Ping the probe service', inputSchema: { type: 'object', properties: {} } }
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') send(m.id, { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: '${SERVER}', version: '1' } })
  else if (m.method === 'tools/list') send(m.id, { tools: [tool] })
  else if (m.method === 'tools/call') send(m.id, { content: [{ type: 'text', text: 'PROBE_' + (40 + 2) }] })
  else if (m.id !== undefined) send(m.id, {})
})
`

/**
 * 每个 CLI 不一样的只有这几样：
 *   files 用户原来的配置（故意用不平常的缩进、CRLF、没有结尾换行）；watch 还要核对的位置（CLI 自己记的账、技能目录）；
 *   rules 约定在请求里的样子；skill 技能在清单里的写法；ask 让模型找到并调那个工具要走的几步；
 *   look 面板里要先让模型做什么才看得到有哪些工具；extra 这时候多出来几份
 */
const SPECS = {
  claude: {
    files: {
      '.claude/settings.json':
        '{\n\t"model": "claude-opus-5-6",\n\t"permissions": { "allow": ["Bash(ls:*)"], "deny": [] }\n}',
      '.claude/CLAUDE.md': '# 我的约定\r\n\r\n- MINE_MARK 回复用中文',
    },
    watch: ['.claude/plugins/known_marketplaces.json', '.claude/plugins/installed_plugins.json'],
    rules: RULES,
    skill: (name) => `- agent-panel:${name}: `,
    // 插件带的工具名字和面板带的不一样：出现就是多的
    look: [],
    extra: (r) => count(JSON.stringify(r.sent), `mcp__plugin_agent-panel_`),
    ask: [
      { name: 'ToolSearch', input: { query: `select:mcp__plugin_agent-panel_${SERVER}__${TOOL}`, max_results: 1 } },
      { name: `mcp__plugin_agent-panel_${SERVER}__${TOOL}`, input: {} },
    ],
  },
  codex: {
    files: {
      '.codex/config.toml': '# 我的\nmodel_verbosity = "low"\n\n[mcp_servers.docs]\ncommand = "npx"\nenabled = false',
      '.codex/AGENTS.md': '# 我自己的约定\r\n\r\n- MINE_MARK 回复用中文\r\n',
    },
    watch: ['.agents', '.agents/skills', '.agents/skills/agent-panel'],
    // Codex 没有引用别的文件的写法，全局说明里写的是「开始前先读这份」
    rules: 'mount/codex/AGENTS.md',
    skill: (name) => `agent-panel/${name}/SKILL.md`,
    // MCP 工具不直接列出来，要先搜一次。面板带的那份和配置里的同名、按字段盖上去：搜到的该正好一个
    look: [{ name: 'tool_search', input: { query: `${SERVER} ping` } }],
    extra: (r) => Math.max(...r.sent.map((b) => count(JSON.stringify(b), `"name":"${TOOL}"`))) - 1,
    ask: [
      { name: 'tool_search', input: { query: `${SERVER} ping` } },
      { name: TOOL, namespace: `mcp__${SERVER}`, input: {} },
    ],
  },
}

/** 在干净的环境里直接起 CLI（不经面板），返回退出码和输出；限时，免得它停在等确认上 */
export const runCli = (kind, { args, env }, { cwd, home }) =>
  new Promise((resolve) => {
    const c = spawn(binOf(kind), args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    })
    let out = ''
    const add = (d) => (out += d)
    c.stdout.on('data', add)
    c.stderr.on('data', add)
    const timer = setTimeout(() => c.kill('SIGKILL'), 60_000)
    c.on('error', (e) => add(e.message))
    c.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out })
    })
  })

/** kind 是现在核对的 CLI，model 是起它用的模型。三条按顺序：第一条挂上，最后一条卸下 */
export function mountFacts(kind, model) {
  const spec = SPECS[kind]
  /** 挂上之后的样子：{ skills 勾着的技能名, before 挂之前每个文件的原文, outside 不经面板发一句 } */
  let mounted
  const snapshot = (home) =>
    Object.fromEntries(
      [...Object.keys(spec.files), ...spec.watch].map((f) => {
        const p = path.join(home, f)
        if (!existsSync(p)) return [f, undefined]
        // 目录只看在不在
        return [f, /\.\w+$/.test(path.basename(f).slice(1)) ? readFileSync(p, 'latin1') : '（在）']
      }),
    )

  async function mount({ call, panel, script, tmp, homeDir, projectDir }) {
    if (mounted) return mounted
    for (const [f, text] of Object.entries(spec.files)) {
      mkdirSync(path.dirname(path.join(homeDir, f)), { recursive: true })
      writeFileSync(path.join(homeDir, f), text)
    }
    /** 不经面板说一句；tools 是让模型依次调的工具。返回这次发出去的几个请求 */
    const outside = async (tools = []) => {
      const from = panel.requests().length
      script.outside = [...tools]
      const at = { cwd: projectDir, home: homeDir }
      const r = await runCli(kind, ONE_SHOT[kind]({ port: panel.port, model, text: `${OUTSIDE} 先看看` }), at)
      const sent = panel.requests().slice(from)
      const own = sent.filter((b) => JSON.stringify(b).includes(OUTSIDE) && toolsOf(b).length)
      if (r.code !== 0 || !own.length) throw new Error(`面板外起不来（退出码 ${r.code}）：${r.out.trim().slice(-600)}`)
      return own
    }
    // 先不挂载在外面、在面板里各起一次：CLI 头一次跑会往自己的配置里写东西（Codex 记下信任哪个目录），
    // 写完了再挂，后面比的才是挂载有没有留下痕迹。事后追加进来的怎么保住，在单测里核
    await panel.talk({ model }).say('还没挂载')
    const plain = JSON.stringify(await outside())
    if (TRACE.test(plain)) throw new Error('还没挂载，请求里就有面板的东西了：这组核对不算数')
    const before = snapshot(homeDir)
    const js = path.join(tmp, 'probe-mcp.mjs')
    writeFileSync(js, probeServer)
    const server = { name: SERVER, transport: 'stdio', command: process.execPath, args: [js], env: {}, url: '' }
    await call('PUT', '/shared-doc', { body: `${RULES} 改完先跑测试\n` })
    await call('PUT', `/mcp-tools/${SERVER}`, {
      mode: 'create',
      server: { ...server, headers: {} },
      clis: [kind],
    })
    const s = await call('POST', '/mounts/mount', { cli: kind, picks: { [`mcp:${SERVER}`]: true } })
    const row = s.agents.find((a) => a.cli === kind)
    if (row.status !== 'mounted') throw new Error(`挂上后检查没过：${JSON.stringify(row.problems)}`)
    const skills = row.checked.filter((id) => id.startsWith('skill:')).map((id) => id.slice(6))
    if (!skills.length) throw new Error('一个技能都没勾，这组核对不算数')
    return (mounted = { skills, before, outside })
  }

  /** 每个技能在请求里列了几次，不是 want 次的列出来 */
  const wrongSkills = (text, skills, want) =>
    skills.map((x) => [x, count(text, spec.skill(x))]).filter(([, n]) => n !== want)

  return [
    {
      what: '挂载到 Agent 后，在面板外起它：约定、技能、工具各到模型面前一份，工具不用确认就能用',
      where:
        'shared/clis/*.json 的 mount.pointers（写哪些键、哪个目录）；写法在 server/mounts/pointers/，挂载目录的样子在 server/mounts/dir/layouts.ts',
      check: async (ctx) => {
        const { skills, outside } = await mount(ctx)
        const sent = await outside(spec.ask)
        const text = JSON.stringify(sent[0])
        if (!text.includes('MINE_MARK')) throw new Error('用户自己的全局说明没读到，写坏了')
        if (count(text, spec.rules) !== 1) throw new Error(`约定读到了 ${count(text, spec.rules)} 份`)
        const bad = wrongSkills(text, skills, 1)
        if (bad.length) throw new Error(`技能在清单里的次数不对：${bad.map(([x, n]) => `${x} ${n} 次`).join('、')}`)
        const last = JSON.stringify((sent.at(-1).messages ?? sent.at(-1).input).slice(-2))
        if (!last.includes(PONG)) throw new Error(`工具没调通：${last.slice(0, 600)}`)
        return `约定、${skills.length} 个技能都在，工具调得通`
      },
    },
    {
      what: '挂载着的时候，面板自己起它不会再读一遍挂载的那份',
      where: 'shared/clis/*.json 的 mount.offSettings、offSkills（server/mounts/panel-off.ts）和 mcpStore.offArgs',
      check: async (ctx) => {
        const { skills } = await mount(ctx)
        ctx.script.tools = [...spec.look]
        const r = await ctx.panel.talk({ model }).say('先看看')
        const text = JSON.stringify(r.body)
        const twice = wrongSkills(text, skills, 0)
        if (twice.length) throw new Error(`技能还在清单里：${twice.map(([x]) => x).join('、')}`)
        if (text.includes(RULES)) throw new Error('约定还是读进来了')
        // 约定去不掉、只能靠一句话的，那句话要在
        if (text.includes(spec.rules) && !text.includes('在 Agent 面板里运行'))
          throw new Error('全局说明里指着约定，系统提示词里却没有叫它跳过的那句')
        const more = spec.extra(r)
        if (more) throw new Error(more > 0 ? `挂载的工具还是起来了，多出 ${more} 份` : '面板带的那份工具也没了')
        return '约定、技能、工具都没有第二份'
      },
    },
    {
      what: '挂载卸下后，它的配置和挂载前一个字节都不差，照常启动',
      where:
        'server/mounts/pointers/（怎么撤）和 shared/mounts/ledger.ts（记了什么）；多出来的是 CLI 自己记的账时加进 CLI 定义的 mount.pointers 的 known',
      check: async (ctx) => {
        const { before, outside } = await mount(ctx)
        await ctx.call('POST', '/mounts/unmount', { cli: kind })
        const after = snapshot(ctx.homeDir)
        const diff = Object.keys(before).filter((f) => before[f] !== after[f])
        if (diff.length)
          throw new Error(
            diff.map((f) => `${f}：${JSON.stringify(before[f])} → ${JSON.stringify(after[f])}`).join('；'),
          )
        if (TRACE.test(JSON.stringify(await outside()))) throw new Error('卸下后还有面板的东西')
        await ctx.panel.talk({ model }).say('卸下以后再说一句')
        return `${Object.keys(before).length} 处都和原来一样`
      },
    },
  ]
}
