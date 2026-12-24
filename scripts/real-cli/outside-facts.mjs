/**
 * 「面板的工具给外面的 Agent 用」（ADR 0114）靠的上游行为，用真 CLI 从挂载写好的配置走一遍（facts.mjs 的一组）。
 * 转接程序、确认窗口、权限表自己的逻辑在 scripts/e2e/24-external.mjs 用假的 CLI 核；这里只核真 CLI 怎么做：
 * 列不列得出来、窗口弹不弹、弹不出来时多快自己回掉、清单变了跟不跟、按 Esc 和超时发来的取消长什么样
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { count, toolsOf } from './harness.mjs'
import { ONE_SHOT, OUTSIDE, runCli, TO_MODEL } from './mount-facts.mjs'
import { hasTmux, openTui } from './tui.mjs'

/** 模型接口限工具名 64 个字符 */
const NAME_MAX = 64
/** 弹窗等多久（facts.mjs 起服务时按这个传）：正式的是 100 秒。要留够窗口弹出来、按键的时间 */
export const ASK_MS = 12_000
const MARK = 'OUTSIDE_LESSON_MARK'

const record = (title) => ({
  name: 'knowledge_record',
  input: {
    kind: 'lesson',
    title,
    rule: `${title}：改 src 里的表之前先跑一遍检查脚本，不然导出会失败`,
    paths: ['src/**'],
  },
})
const lookup = { name: 'knowledge_lookup', input: { files: ['src/items.csv'] } }

/**
 * 每个 CLI 不一样的：
 *   steps 让模型找到并调一个 MCP 工具要走的几步（两家都不直接列 MCP 工具，要先搜）；server 是挂上去的那一条在它那里的名字；
 *   names 从请求里取出这个服务的工具全名；look 面板里要先让模型做什么才看得到有哪些工具；found 刚才搜到的有没有这个工具；yes / no 是确认窗口里点同意、拒绝按的键；
 *   probe 起它时多带一个探针服务的写法；timeout 等工具等不及了会不会取消（秒），不会的不写；
 *   open 完全放开（什么都不问用户）的写法；follows 清单变了，开着的会话跟不跟
 */
const SPECS = {
  claude: {
    server: 'plugin_agent-panel_panel-tools',
    steps: ({ name, input }, server) => [
      { name: 'ToolSearch', input: { query: `select:mcp__${server}__${name}`, max_results: 1 } },
      { name: `mcp__${server}__${name}`, input },
    ],
    names: (sent, server) => JSON.stringify(sent).match(new RegExp(`mcp__${server}__\\w+`, 'g')) ?? [],
    look: [],
    found: (b, name) => new RegExp(`"tool_reference"[^}]*${name}`).test(JSON.stringify(b.messages.at(-1))),
    yes: ['Up', 'Enter'],
    no: ['Enter'],
    probe: ({ file, log }) => [
      '--mcp-config',
      JSON.stringify({ mcpServers: { slowprobe: { command: process.execPath, args: [file, log] } } }),
      '--allowedTools=mcp__slowprobe',
    ],
    open: ['--dangerously-skip-permissions'],
    follows: true,
  },
  codex: {
    server: 'panel_tools',
    steps: ({ name, input }, server) => [
      { name: 'tool_search', input: { query: name } },
      { name, namespace: `mcp__${server}`, input },
    ],
    names: (sent, server) =>
      sent
        .flatMap((b) => b.input.filter((m) => m.type === 'tool_search_output').flatMap((m) => m.tools))
        .filter((t) => t.name === `mcp__${server}`)
        .flatMap((t) => t.tools.map((x) => `${t.name}__${x.name}`)),
    look: [{ name: 'tool_search', input: { query: 'knowledge_lookup' } }],
    found: (b, name) =>
      JSON.stringify(b.input.findLast((m) => m.type === 'tool_search_output') ?? '').includes(`"name":"${name}"`),
    yes: ['Enter'],
    no: ['Down', 'Enter'],
    probe: ({ file, log }) => [
      '-c',
      `mcp_servers.slowprobe={command=${JSON.stringify(process.execPath)},args=${JSON.stringify([file, log])},default_tools_approval_mode="approve",tool_timeout_sec=5}`,
    ],
    timeout: 5,
    open: ['--dangerously-bypass-approvals-and-sandbox'],
    follows: false,
  },
}

/** 探针服务：slow 一直不返回，ask 弹一个确认窗口、点了才返回。收到的每条消息都记下来 */
const PROBE = `import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })
const asked = new Map()
createInterface({ input: process.stdin }).on('line', (line) => {
  appendFileSync(process.argv[2], line + '\\n')
  const m = JSON.parse(line)
  if (m.method === 'initialize')
    send({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'slowprobe', version: '1' } } })
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: [tool('slow_wait'), tool('ask_first')] } })
  else if (m.method === 'tools/call' && m.params.name === 'ask_first') {
    asked.set('q' + m.id, m.id)
    send({ id: 'q' + m.id, method: 'elicitation/create', params: { message: 'PROBE_ASKS', requestedSchema: { type: 'object', properties: {} } } })
  } else if (m.method === 'tools/call') return
  else if (m.method && m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'no' } })
  else if (asked.has(m.id)) send({ id: asked.get(m.id), result: { content: [{ type: 'text', text: 'PROBE_ANSWER_' + m.result?.action }] } })
})
`

/** kind 是现在核对的 CLI，model 是起它用的模型。第一条挂上，后面几条都靠它挂着，最后一条卸下 */
export function outsideFacts(kind, model) {
  const spec = SPECS[kind]
  const toModel = (ctx) => TO_MODEL[kind]({ port: ctx.panel.port, model })
  const stepsOf = (calls, server = spec.server) => calls.flatMap((c) => spec.steps(c, server))
  const ownOf = (list) => list.filter((b) => JSON.stringify(b).includes(OUTSIDE) && toolsOf(b).length > 1)

  /** 不开界面说一句，让模型依次调 calls；返回它发给模型的请求。more 是多带的参数 */
  async function say(ctx, calls, more = []) {
    const from = ctx.panel.requests().length
    ctx.script.outside = stepsOf(calls)
    const one = ONE_SHOT[kind]({ port: ctx.panel.port, model, text: `${OUTSIDE} 做一下` })
    one.args.push(...more)
    // 容器里多半是 root，不写它 Claude Code 不让完全放开
    one.env.IS_SANDBOX = '1'
    const r = await runCli(kind, one, { cwd: ctx.projectDir, home: ctx.homeDir })
    const sent = ownOf(ctx.panel.requests().slice(from))
    if (r.code !== 0 || !sent.length) throw new Error(`起不来（退出码 ${r.code}）：${r.out.trim().slice(-600)}`)
    return sent
  }
  const lastOf = (sent) => JSON.stringify((sent.at(-1).messages ?? sent.at(-1).input).slice(-2))

  let mounted
  const mount = async (ctx) => {
    if (mounted) return
    const s = await ctx.call('POST', '/mounts/mount', { cli: kind })
    const row = s.agents.find((a) => a.cli === kind)
    if (row.status !== 'mounted') throw new Error(`挂上后检查没过：${JSON.stringify(row.problems)}`)
    mounted = true
  }
  /** 「记教训」那一行改成先问、不许；接口只收面板页面发来的 */
  const setPerm = async (ctx, level) => {
    const { origin } = new URL(ctx.baseUrl)
    const r = await fetch(`${ctx.baseUrl}/mounts/perms`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ id: 'panel.write', level }),
    })
    if (!r.ok) throw new Error(`改权限表没成：${await r.text()}`)
  }

  /** 开界面。send 让模型依次调 calls（头一句是打开时就发的），reached 等到模型收到带这段文字的结果 */
  async function withUi(ctx, first, more, go) {
    ctx.script.outside = [...first]
    let from = ctx.panel.requests().length
    const to = toModel(ctx)
    const ui = await openTui(kind, {
      home: ctx.homeDir,
      cwd: ctx.projectDir,
      text: `${OUTSIDE} 做一下`,
      args: [...to.args, ...more],
      env: to.env,
    })
    const news = () => ownOf(ctx.panel.requests().slice(from))
    const send = async (steps) => {
      from = ctx.panel.requests().length
      ctx.script.outside = [...steps]
      await ui.type(`${OUTSIDE} 再来`)
      // 上一轮刚结束那一下按的回车会被它吃掉，话还停在输入框里：没发出去就再按
      const sent = () => ctx.waitFor(() => news().length > 0, { timeout: 4000, label: '这句发出去' })
      for (
        let i = 0;
        i < 4 &&
        !(await sent().then(
          () => true,
          () => false,
        ));
        i++
      )
        await ui.keys('Enter')
    }
    const reached = (text) =>
      ctx
        .waitFor(() => news().some((b) => JSON.stringify((b.messages ?? b.input).slice(-2)).includes(text)), {
          timeout: 60_000,
          label: `模型收到「${text}」`,
        })
        .catch((e) => {
          throw new Error(`${e.message}\n${lastOf(news()).slice(-800)}\n${ui.screen().slice(-1200)}`)
        })
    try {
      return await go({ ui, send, reached, news })
    } finally {
      ui.close()
    }
  }
  const NO_TMUX = '这台机器没有 tmux，没核对'

  return [
    {
      what: '挂载后在外面能用面板的工具：列得出来、调得到，名字不超长，一个会话里几次调用带的会话号一样',
      where:
        '名字：shared/external/ids.ts；条目怎么写：server/external/entry-server.ts；会话号从哪取：shared/clis/*.json 的 mount.outside',
      check: async (ctx) => {
        await mount(ctx)
        // 刚记的教训还没确认，只有同一个会话查得到：查得到就说明两次调用认成了一个会话
        const sent = await say(ctx, [record(MARK), lookup])
        const names = [...new Set(spec.names(sent, spec.server))]
        if (!names.some((n) => n.endsWith('__knowledge_lookup'))) throw new Error(`没列出面板的工具：${names}`)
        const long = names.filter((n) => n.length > NAME_MAX)
        if (long.length) throw new Error(`名字超过 ${NAME_MAX} 个字符：${long}`)
        const last = lastOf(sent)
        if (!last.includes('knowledge_lookup') || !last.includes(`### ${MARK}`))
          throw new Error(`没调通，或两次调用没认成一个会话：${last.slice(-800)}`)
        return `${names.length} 个，最长 ${Math.max(...names.map((n) => n.length))} 个字符`
      },
    },
    {
      what: '面板自己起它时，给外面用的那一条不起来，工具不会有两份',
      where:
        '面板启动时怎么关：server/mounts/panel-off.ts、shared/clis/*.json 的 mcpStore.offArgs；兜底在 server/external/bridge/',
      check: async (ctx) => {
        await mount(ctx)
        ctx.script.tools = [...spec.look]
        const r = await ctx.panel.talk({ model }).say('先看看')
        const n = count(JSON.stringify(r.sent), `mcp__${spec.server}`)
        if (n) throw new Error(`请求里出现了 ${n} 次`)
        return '没有'
      },
    },
    {
      what: '不开界面、完全放开的时候弹不出确认窗口，它自己马上回掉（Codex 完全放开时回的是同意），面板认得出没有人看过（1 秒以内）',
      where: 'shared/external/limits.ts 的 ASK_FAST_MS、server/external/ask.ts 的 outcomeOf',
      check: async (ctx) => {
        await mount(ctx)
        await setPerm(ctx, 'ask')
        for (const more of [[], spec.open]) {
          const last = lastOf(await say(ctx, [record(`改表之前先跑检查脚本（弹不出来 ${more.length}）`)], more))
          if (!last.includes('弹不出确认窗口')) throw new Error(`${more} 没认出来：${last.slice(-800)}`)
        }
        return '认得出'
      },
    },
    {
      what: '开着界面时在它自己的窗口里问：同意才做，拒绝不做，到点收回去以后不算数',
      where: 'server/plugins/mcp-endpoint/elicit.ts、server/external/ask.ts',
      check: async (ctx) => {
        if (!hasTmux()) return NO_TMUX
        await mount(ctx)
        await setPerm(ctx, 'ask')
        return withUi(ctx, stepsOf([record('改表之前先跑检查脚本（同意）')]), [], async ({ ui, send, reached }) => {
          const window = /Agent 面板：记/
          // 人看完再点总要一两秒；太快的拒绝会被当成弹不出来
          const answer = async (keys) => {
            await ui.until(window, { what: '确认窗口' })
            await new Promise((r) => setTimeout(r, 1500))
            await ui.keys(...keys)
          }
          await answer(spec.yes)
          await reached('待确认')
          await send(stepsOf([record('改表之前先跑检查脚本（拒绝）')]))
          await answer(spec.no)
          await reached('用户没有同意')
          await send(stepsOf([record('改表之前先跑检查脚本（到点）')]))
          await ui.until(window, { what: '确认窗口' })
          await reached('窗口已经作废')
          await ui.until(window, { what: '确认窗口', ms: 15_000, gone: true })
          return '三种都对，到点后窗口收掉了'
        })
      },
    },
    {
      what: `面板的工具清单变了，开着的会话${spec.follows ? '当场跟上' : '不跟着变，要新开会话'}`,
      where: spec.follows
        ? 'server/external/endpoint.ts 发的 notifications/tools/list_changed'
        : '跟得上了就可以去掉「新开的会话才按新的来」的说法：shared/clis/*.json、web/src/components/settings/mounts/',
      remind: !spec.follows,
      check: async (ctx) => {
        if (!hasTmux()) return NO_TMUX
        await mount(ctx)
        await setPerm(ctx, 'allow')
        return withUi(ctx, stepsOf([record('改表之前先跑检查脚本（清单）')]), [], async ({ send, reached, news }) => {
          await reached('待确认')
          await setPerm(ctx, 'deny')
          // 通知到它那里、重新拉一次清单
          await new Promise((r) => setTimeout(r, 2000))
          await send(stepsOf([record('改表之前先跑检查脚本（不许）')]).slice(0, 1))
          await ctx.waitFor(() => news().length > 1, { timeout: 60_000, label: '搜完那一次' })
          const now = spec.found(news().at(-1), 'knowledge_record')
          if (now === spec.follows) throw new Error(now ? '不许以后还搜得到' : '不许以后就搜不到了')
          await setPerm(ctx, 'ask')
          return now ? '还搜得到（调的时候面板会拦）' : '搜不到了'
        })
      },
    },
    {
      what: spec.timeout ? '按 Esc 和等不及了，发来的取消一个样；弹着确认窗口时不算在等的时间里' : '按 Esc 会发来取消',
      where:
        'server/plugins/mcp-endpoint/job-box.ts：收到取消就停作业，所以一次调用不能拖到它等不及（shared/external/limits.ts 的 CAP_MS、TOTAL_MS）。两种分得开了，等不及的就可以让作业接着跑',
      check: async (ctx) => {
        if (!hasTmux()) return NO_TMUX
        const file = path.join(ctx.tmp, 'slow-probe.mjs')
        const log = path.join(ctx.tmp, 'slow-probe.jsonl')
        writeFileSync(file, PROBE)
        const got = (method) =>
          (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
            .map((l) => JSON.parse(l))
            .filter((m) => m.method === method)
        const slow = stepsOf([{ name: 'slow_wait', input: {} }], 'slowprobe')
        const args = spec.probe({ file, log })
        return withUi(ctx, slow, args, async ({ ui, send, reached }) => {
          const times = (method, n) =>
            ctx
              .waitFor(() => got(method).length >= n, { timeout: 60_000, label: `第 ${n} 个 ${method}` })
              .catch((e) => {
                throw new Error(`${e.message}\n${ui.screen().slice(-1200)}`)
              })
          await times('tools/call', 1)
          await ui.keys('Escape')
          await times('notifications/cancelled', 1)
          const reasons = () => got('notifications/cancelled').map((m) => m.params.reason)
          if (!spec.timeout) return `Esc：${reasons()[0]}`
          await send(slow)
          await times('notifications/cancelled', 2)
          await send(stepsOf([{ name: 'ask_first', input: {} }], 'slowprobe'))
          await ui.until(/PROBE_ASKS/, { what: '探针的窗口' })
          await new Promise((r) => setTimeout(r, (spec.timeout + 3) * 1000))
          await ui.keys(...spec.yes)
          await reached('PROBE_ANSWER_accept')
          const [esc, late] = reasons()
          if (esc !== late) throw new Error(`分得开了：Esc 是「${esc}」，等不及是「${late}」`)
          return `都是「${esc}」；窗口开了 ${spec.timeout + 3} 秒再点，结果照样收到`
        })
      },
    },
    {
      what: '卸下以后，给外面用的那一条从它的配置里消失，凭据删掉',
      where: 'server/mounts/apply.ts、server/external/keys.ts',
      check: async (ctx) => {
        await mount(ctx)
        await setPerm(ctx, null)
        await ctx.call('POST', '/mounts/unmount', { cli: kind })
        if (existsSync(path.join(ctx.dataDir, 'mount/keys', `${kind}.json`))) throw new Error('凭据还在')
        const text = JSON.stringify(await say(ctx, []))
        if (spec.names([JSON.parse(text)].flat(), spec.server).length) throw new Error('工具还列着')
        return '没有了'
      },
    },
  ]
}
