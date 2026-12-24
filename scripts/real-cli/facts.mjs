/**
 * 面板做决定时依据的上游事实，用真的 Claude Code / Codex + 本地假接口（echo-model.mjs，不花钱、不登录）逐条核对。
 * CLI 几天一版，这些事变了不会报错，只会悄悄变差（多花钱、提示词说的工具不存在、该关的关不掉），所以在 CI 里每天跑一遍
 * （.github/workflows/real-cli.yml）。一条不成立时打印「哪条事实变了、现在是什么样、面板里哪里要跟着改」，其余的照样核对完。
 *
 * 加一条：往下面 KINDS 那个 CLI 的 facts 里加 { what, where, check }，check 返回实际情况的一句话，不成立就抛错；
 * 只是该跟进、不影响现在用的写 remind: true（报出来但不算失败）。
 *
 * 用法：平时用 check.mjs（和 system-prompt-resume.mjs 一起跑、能自动装 CLI）；单独跑
 *   node scripts/real-cli/facts.mjs claude codex     # 不写就跑找得到的；怎么指定程序见 harness.mjs 开头
 *   REAL_CLI_ONLY=挂载 node scripts/real-cli/facts.mjs  # 只核对说明里带这个词的几条
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardFacts } from './guard-facts.mjs'
import { innerKind as kind, realPanel, runClean, toolsOf, versionOf } from './harness.mjs'
import { mountFacts, OUTSIDE } from './mount-facts.mjs'
import { ASK_MS, outsideFacts } from './outside-facts.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const catalog = JSON.parse(readFileSync(path.join(root, 'shared/models/catalog.json'), 'utf8')).models

/** 两份名单差在哪，写成一句话；一样时是空串 */
const listDiff = (now, want) =>
  [
    ['多了', now.filter((x) => !want.includes(x))],
    ['少了', want.filter((x) => !now.includes(x))],
  ]
    .filter(([, xs]) => xs.length)
    .map(([k, xs]) => `${k} ${xs.join('、')}`)
    .join('；')

/** 名单该是空的：不空时按 why 报（assert.deepEqual 会在后面拖一长段对比，汇总里看不清） */
const none = (xs, why) => {
  if (xs.length) throw new Error(why(xs.join('、')))
}

/** 交给模型的工具名，去掉面板自己的；代码模式的 exec 把里面能调的也列出来（说明里每个工具一个三级标题） */
const ownTools = (body) =>
  toolsOf(body).flatMap((t) => [
    ...(/^mcp__panel/.test(t.name) ? [] : [t.name]),
    ...(t.name === 'exec' ? [...(t.description ?? '').matchAll(/^### `(\w+)`/gm)].map((m) => `exec:${m[1]}`) : []),
  ])

const words = (s) => s.split(' ').sort()

/** 工具清单、待办工具：两个 CLI 一样的核法。tools 是 { 模型: 名单 } */
const toolFacts = (tools, where) => [
  {
    what: '面板的参数下，交给模型的自带工具就是这些',
    where: `${where}；新工具先看和面板的机制重不重复、面板显示不显示得了，要关就加进去，留着就改这里的名单`,
    check: async ({ first }) => {
      const bad = []
      for (const [model, want] of Object.entries(tools)) {
        const diff = listDiff(ownTools((await first(model)).body), words(want))
        if (diff) bad.push(`${model}：${diff}`)
      }
      none(bad, (x) => x)
      return Object.entries(tools)
        .map(([m, x]) => `${m} ${words(x).length} 个`)
        .join('，')
    },
  },
  {
    what: '没有自带的待办工具',
    where: '又有了：CLI 定义（shared/clis/*.json）的 todos 改成 true，Chat 页就会让模型用它、面板显示它',
    check: async ({ first }) => {
      const has = []
      for (const model of Object.keys(tools))
        for (const t of ownTools((await first(model)).body))
          if (/todo|update_plan|^Task(Create|Update|List|Get)$/i.test(t)) has.push(`${model} 的 ${t}`)
      none(has, (x) => `有了 ${x}`)
      return '一个都没有'
    },
  },
]

/**
 * 上下文到多少会压缩：先用小用量起一个会话（第一轮就占了几十万时 Claude Code 会把窗口抬高），
 * 报到 below 不该压，报到 above 该压。数的是对话里「压缩上下文」那几条，顺带看面板认不认得出 CLI 的压缩消息
 */
const compactFact = (what, where, model, below, above) => ({
  what,
  where,
  check: async ({ panel, usage }) => {
    const chat = panel.talk({ model })
    const times = async () =>
      (await chat.task()).messages.flatMap((m) => m.tools ?? []).filter((t) => t.name === '压缩上下文').length
    const upTo = async (n) => {
      // 这一轮的回复和收尾自检那次都报这么多：Claude Code 看的是最大的那次，Codex 看的是最后一次
      Object.assign(usage, { input: n, times: 2 })
      await chat.say(`这一轮占到 ${n}`)
      usage.times = 0
      await chat.say('下一句')
      return times()
    }
    await chat.say('先说一句')
    if (await upTo(below)) throw new Error(`占到 ${below} token 就压缩了，应该还不到`)
    if (!(await upTo(above))) throw new Error(`占到 ${above} token 还没压缩`)
    return `${below} 不压，${above} 压`
  },
})

/** 对话中途换成 to 这个模型：tool 是跑一条命令的工具调用。输出是算出来的，分得清历史里留着的是命令还是结果 */
const switchFact = (to, tool) => ({
  what: '对话中途换模型接着原来的会话：之前的命令和输出都在，同时改了的角色设定也是新的',
  where:
    'shared/clis/*.json 的 modelSwitch：接不上就去掉这个字段（退回开新会话、带上文字）；只是角色设定没换成新的，按 ADR 0015 决策 3 查',
  check: async ({ panel, call, script }) => {
    const chat = panel.talk({ model: script.model })
    await chat.say('先说一句')
    script.tools = [tool('echo OUT_$((40+2))')]
    await chat.say('跑一条命令')
    await call('PATCH', `/tasks/${(await chat.task()).id}`, { model: to })
    await panel.setRole('ROLE_V2 按乙做法做事。')
    const r = await chat.say('换了模型接着做').finally(() => panel.setRole('ROLE_V1 按甲做法做事。'))
    if (r.body.model !== to) throw new Error(`请求里的模型还是 ${r.body.model}`)
    if (/## 之前的对话/.test(r.all)) throw new Error('开了新会话，之前的对话是按文字带过去的')
    const lost = ['先说一句', 'OUT_$((40+2))', 'OUT_42'].filter((x) => !r.all.includes(x))
    none(lost, (x) => `历史里少了 ${x}`)
    if (!JSON.stringify(r.body).includes('ROLE_V2')) throw new Error('角色设定还是旧的')
    return `${script.model} → ${to}，历史 ${r.history.length} 条`
  },
})

/** 不是 git 的项目里要改的几个文件：换行、编码都不是最平常的，撤销要一个字节都不差 */
const PLAIN = { 'a.txt': 'one\r\ntwo\r\nthree\r\n', 'old.txt': '\ufeffalpha\nbeta\n', 'gone.txt': 'bye\n' }
/**
 * 每轮改动靠「动手之前钩子先到」（ADR 0112）：用 CLI 自己的编辑工具在不是 git 的目录里改一轮，
 * 每个文件都要有留底（没有一个是「没来得及」），撤销后和改之前一字不差。tools(目录) 是依次调的工具，want 是该记上的文件
 */
const keepFact = (what, tools, want) => ({
  what,
  where:
    '认不出文件的看 server/hooks/guards-edit.ts 的 editTargets、shared/hooks/ 里怎么读工具参数；钩子没在动手之前到的看 shared/clis/*.json 的 hooks',
  check: async ({ panel, call, script, tmp }) => {
    const dir = path.join(tmp, 'plain')
    mkdirSync(dir)
    for (const [f, s] of Object.entries(PLAIN)) writeFileSync(path.join(dir, f), s)
    const { workflowId } = panel.project
    const plain = { name: '不是 git', description: '', path: dir, categoryId: '', workflowId }
    const { id: projectId } = await call('POST', '/projects', plain)
    const chat = panel.talk({ model: script.model, projectId })
    await chat.say('先说一句')
    script.tools = tools(dir)
    await chat.say('改几个文件')
    const task = await chat.task()
    const m = task.messages.filter((x) => x.turnChanges).at(-1)
    const files = m?.turnChanges.files.map((x) => x.path).sort() ?? []
    const failed = task.messages.flatMap((x) => x.tools ?? []).filter((t) => t.failed)
    none(failed, () => `工具没做成：${JSON.stringify(failed.map((t) => [t.name, t.label, t.output])).slice(0, 600)}`)
    if (files.join() !== want.join())
      throw new Error(`记上的是 ${files.join('、') || '（没有）'}，该是 ${want.join('、')}`)
    none(m.turnChanges.unkept ?? [], () => `有的没留底：${JSON.stringify(m.turnChanges.unkept)}`)
    const r = await call('POST', `/tasks/${task.id}/turn-revert`, { msg: m.id })
    if (!r.ok) throw new Error(`撤不了：${JSON.stringify(r)}`)
    const now = (f) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : undefined)
    none(
      [...want, ...Object.keys(PLAIN)].filter((f) => now(f) !== PLAIN[f]),
      (x) => `撤完和原来不一样：${x}`,
    )
    return `${files.join('、')} 都有留底，撤得回去`
  },
})

/** CLI 自己列的模型（账号登录时模型菜单里的那份），模型目录里要有同名的一条 */
const modelsFact = {
  what: 'CLI 内置的模型在面板的模型目录里都有',
  where: 'shared/models/catalog.json（按官方文档核对上下文、最大输出、强度，写上来源，见 docs/model-catalog.md）',
  // 新模型没进目录时按同系列最近的一条算，能用，只是数值可能不准：提醒就行
  remind: true,
  check: async ({ call }) => {
    const { models, error } = await call('GET', `/clis/${kind}/models?auth=account&refresh=1`)
    if (error || models.length < 2) throw new Error(`读不到 CLI 的模型列表：${error || JSON.stringify(models)}`)
    none(
      models.map((m) => m.id).filter((id) => !catalog.some((x) => x.id === id)),
      (x) => `模型目录里没有 ${x}`,
    )
    return models.map((m) => m.id).join('、')
  },
}

const CLAUDE_TOOLS = 'AskUserQuestion Bash Edit ExitPlanMode NotebookEdit Read Skill TaskStop WebFetch WebSearch Write'
const CODEX_MCP = 'list_mcp_resources list_mcp_resource_templates read_mcp_resource'
const nested = (s) => s.replace(/\w+/g, 'exec:$&')

const KINDS = {
  claude: {
    cli: {
      protocol: 'anthropic',
      model: 'claude-opus-5-6',
      models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'deepseek-v4-flash'],
    },
    facts: [
      ...toolFacts(
        { 'claude-opus-5-6': CLAUDE_TOOLS, 'claude-haiku-5-5': CLAUDE_TOOLS, 'deepseek-v4-flash': CLAUDE_TOOLS },
        'shared/clis/claude.json 里 --disallowedTools 那几条',
      ),
      {
        what: '自带技能 loop、workflow-authoring、update-config 关得掉',
        where: 'shared/clis/claude.json 的 hooks.files（skillOverrides）；改名或拆分了就跟着改名单',
        check: async ({ first }) => {
          const text = JSON.stringify((await first('claude-opus-5-6')).body)
          // 技能清单的写法：「- 名字: 说明」
          const listed = [...text.matchAll(/\\n- ([a-z][\w-]+): /g)].map((m) => m[1])
          if (!listed.includes('code-review'))
            throw new Error(`没找到技能清单，写法可能变了：${listed.join('、') || '一个都没有'}`)
          none(
            listed.filter((x) => ['loop', 'workflow-authoring', 'update-config'].includes(x)),
            (x) => `还在清单里：${x}`,
          )
          return '清单里没有这三个'
        },
      },
      compactFact(
        'Claude 自家的 1M 模型不传百分比时，约 37 万 token 压缩',
        'shared/clis/claude.json 的 autoCompactOwn：触发点变了先看还值不值得交给它决定，不值得就去掉这个字段（回到 70%）；设置页的说明跟着改',
        'claude-opus-5-6',
        340_000,
        380_000,
      ),
      compactFact(
        '别家的 1M 模型按面板传的 70% 压缩',
        'shared/clis/claude.json 的 autoCompactEnv（环境变量不认了就换新的写法），窗口认错了看 limitEnv',
        'deepseek-v4-flash',
        660_000,
        720_000,
      ),
      switchFact('claude-sonnet-5-6', (command) => ({ name: 'Bash', input: { command } })),
      keepFact(
        'Edit、Write 动手之前钩子先到，参数里有要改的文件',
        (dir) => [
          { name: 'Read', input: { file_path: path.join(dir, 'a.txt') } },
          { name: 'Edit', input: { file_path: path.join(dir, 'a.txt'), old_string: 'two', new_string: '2' } },
          { name: 'Read', input: { file_path: path.join(dir, 'old.txt') } },
          { name: 'Write', input: { file_path: path.join(dir, 'old.txt'), content: 'ALPHA\n' } },
          { name: 'Write', input: { file_path: path.join(dir, 'new.txt'), content: 'n\n' } },
        ],
        ['a.txt', 'new.txt', 'old.txt'],
      ),
      modelsFact,
      ...mountFacts('claude', 'claude-opus-5-6'),
      ...outsideFacts('claude', 'claude-opus-5-6'),
      ...guardFacts('claude', 'claude-opus-5-6'),
    ],
  },
  codex: {
    cli: {
      protocol: 'openai-responses',
      model: 'gpt-5.6-sol',
      models: ['gpt-5.6-sol', 'gpt-6.1-sol', 'gpt-5.5', 'deepseek-v4-flash'],
    },
    facts: [
      // 排在最前：前一条对话还在后台起标题的 Codex 读到新配置，也会把条目起起来，看着像没关掉
      {
        what: '全局配置里插件给面板外用的 MCP 条目，面板启动时不会再起一份',
        where: 'shared/clis/codex.json 的 mcpStore.offArgs（server/mcp-library/plugin-entries.ts 按它拼参数）',
        check: async ({ panel, tmp }) => {
          // 两条都是一启动就留下记号：带插件标记的该被关掉，用户自己装的照样起（证明 Codex 真的读了这份配置）
          const mark = (name) => path.join(tmp, `mcp-${name}.started`)
          const entry = (name, more = '') =>
            `[mcp_servers.${name}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ["-e", ${JSON.stringify(
              `require('fs').writeFileSync(${JSON.stringify(mark(name))}, '')`,
            )}]\n${more}\n`
          const config = path.join(tmp, 'home/.codex/config.toml')
          const before = existsSync(config) ? readFileSync(config, 'utf8') : ''
          mkdirSync(path.dirname(config), { recursive: true })
          const plugin = entry('gptimage', '[mcp_servers.gptimage.env]\nAGENT_PANEL_PLUGIN_ENTRY = "gpt-image"\n')
          writeFileSync(config, `${before}\n${plugin}${entry('mine')}`)
          await panel.talk({ model: 'gpt-5.5' }).say('先看看')
          writeFileSync(config, before)
          if (!existsSync(mark('mine'))) throw new Error('用户自己装的那条也没起来：配置没被读到，这条核对不算数')
          if (existsSync(mark('gptimage'))) throw new Error('带插件标记的那条还是起来了')
          return '带插件标记的没起，用户自己装的照样起'
        },
      },
      ...toolFacts(
        {
          'gpt-5.6-sol': `exec wait ${nested(`${CODEX_MCP} apply_patch exec_command view_image write_stdin`)}`,
          'gpt-5.5': `${CODEX_MCP} apply_patch exec_command tool_search view_image web_search write_stdin`,
          'deepseek-v4-flash': `${CODEX_MCP} exec_command goals/create_goal goals/get_goal goals/update_goal message_user/request_user_input view_image web_search write_stdin`,
        },
        'shared/clis/codex.json 的 args（--disable 和 -c 那几条）',
      ),
      {
        what: '自带的子 Agent 关得掉',
        where: 'shared/clis/codex.json 里 opt.noBuiltinAgents 那两条：派出去的子 Agent 面板看不到',
        check: async ({ first }) => {
          for (const model of ['gpt-5.6-sol', 'gpt-5.5'])
            none(
              ownTools((await first(model)).body).filter((x) => /agent/.test(x)),
              (x) => `${model} 还有 ${x}`,
            )
          return 'gpt-5.6-sol、gpt-5.5 都没有'
        },
      },
      compactFact(
        '1M 模型按面板换算的 token 数（70%）压缩',
        'shared/clis/codex.json 的 model_auto_compact_token_limit、model_context_window',
        'gpt-5.6-sol',
        700_000,
        745_000,
      ),
      // 跨「代码模式」的两档（gpt-5.5 和 gpt-5.6）之间换，Codex 自己先用旧模型压缩一次再接着做，历史只剩摘要，不在这里核
      switchFact('gpt-6.1-sol', (cmd) => ({ name: 'exec_command', input: { cmd } })),
      keepFact(
        'apply_patch 动手之前钩子先到，一个补丁里改、改名、删除、新建的文件都在参数里',
        () => [
          {
            name: 'apply_patch',
            input: [
              '*** Begin Patch',
              '*** Update File: a.txt',
              '@@',
              ' one',
              '-two',
              '+2',
              '*** Update File: old.txt',
              '*** Move to: sub/moved.txt',
              '@@',
              '-beta',
              '+BETA',
              '*** Delete File: gone.txt',
              '*** Add File: new.txt',
              '+n',
              '*** End Patch',
              '',
            ].join('\n'),
          },
        ],
        ['a.txt', 'gone.txt', 'new.txt', 'old.txt', 'sub/moved.txt'],
      ),
      modelsFact,
      ...mountFacts('codex', 'gpt-5.5'),
      ...outsideFacts('codex', 'gpt-5.5'),
      // 新模型走「代码模式」，工具套在 exec 里面：钩子照样要逐个触发
      ...guardFacts('codex', 'gpt-5.6-sol'),
    ],
  },
}

// 外层：每个 CLI 用干净的环境单独起一个自己
const only = process.env.REAL_CLI_ONLY ?? ''
if (!kind) {
  const failed = runClean(fileURLToPath(import.meta.url), Object.keys(KINDS), process.argv.slice(2), {
    REAL_CLI_ONLY: only,
  })
  process.exit(failed ? 1 : 0)
}

const { runShard } = await import('../e2e/harness.mjs')
const { cli, facts } = KINDS[kind]
await runShard(
  `真实 ${kind} ${versionOf(kind)}：面板依据的事实`,
  async (api) => {
    // 接下来 times 次请求报多少用量：报完回到平常的小用量，不然压缩完又满、会一直压下去
    const usage = { input: 0, times: 0 }
    // 接下来几次请求让模型依次调这几个工具；outside 是不经面板直接起 CLI 时的（mount-facts.mjs）
    const script = { model: cli.model, tools: [], outside: [] }
    const panel = await realPanel(api, cli, {
      reply: (body) => {
        // 只给对话自己的请求（带着角色设定）：起标题这类辅助请求在别的目录里跑，被它拿走就没人做了
        const text = JSON.stringify(body)
        // 开着界面时它另发一次请求起标题，也带着这句话：Codex 的只带一个工具，Claude Code 的不带
        const outside = text.includes(OUTSIDE) && toolsOf(body).length > 1
        const tool = (text.includes('ROLE_V') ? script.tools : outside ? script.outside : []).shift()
        if (tool) return { tool }
        return usage.times-- > 0 ? { input: usage.input } : {}
      },
    })
    // 同一个模型的第一句只发一次，几条事实一起用
    const cache = new Map()
    const first = (model) => cache.get(model) ?? cache.set(model, panel.talk({ model }).say('先看看')).get(model)
    let failed = 0
    for (const { what, where, remind, check } of facts.filter((f) => f.what.includes(only))) {
      const line = { cli: kind, what, where, level: 'ok' }
      try {
        line.detail = await check({ ...api, panel, usage, script, first })
        api.step(`${what}：${line.detail}`)
      } catch (e) {
        line.level = remind ? 'remind' : 'fail'
        line.detail = e.message
        if (!remind) failed++
        console.log(`\n${remind ? '该跟进' : '事实变了'}：${what}\n  现在：${line.detail}\n  面板里要改：${where}\n`)
      }
      if (process.env.REAL_CLI_REPORT) appendFileSync(process.env.REAL_CLI_REPORT, `${JSON.stringify(line)}\n`)
    }
    if (failed) throw new Error(`${failed} 条事实变了，见上面`)
  },
  // 真 CLI 冷启动比假的慢：别按测试用的 2 秒判「没有响应」
  { env: { AGENT_PANEL_NO_RESPONSE_MS: '60000', AGENT_PANEL_OUTSIDE_ASK_MS: String(ASK_MS) } },
)
