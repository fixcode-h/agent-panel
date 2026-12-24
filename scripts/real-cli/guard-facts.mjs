/**
 * 「自动保护挂到面板外」（ADR 0115）靠的上游行为，用真 CLI 从挂载写好的配置走一遍（facts.mjs 的一组）。
 * 三个保护自己怎么判断在 server/external/hook/ 的单测和 scripts/e2e/25-outside-guards.mjs 里核；这里只核真 CLI 怎么做：
 * 改文件、结束前跑不跑这几个钩子，说的话到没到模型面前，没点信任时跑不跑、点了以后记在哪，面板自己起它时会不会说两遍
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { count, toolsOf } from './harness.mjs'
import { ONE_SHOT, OUTSIDE, runCli, TO_MODEL } from './mount-facts.mjs'
import { hasTmux, openTui } from './tui.mjs'

/** 教训的标题：改文件之前由钩子带给模型 */
const LESSON = 'GUARD_LESSON_MARK'
/** 检查工具的报错：结束前由钩子推回去。数是算出来的，分得清「跑过了」和「只是命令里写着」 */
const REPORT = 'GUARD_REPORT_42'
const FILE = 'guarded.txt'

/**
 * 每个 CLI 不一样的：
 *   edit 让模型用它自己的工具写这个文件；allow 不开界面时让它不问就能写的参数；
 *   trust 钩子要先点一次信任的：config 记在哪，skip 这一次不看信任的参数，keys 界面上选「全部信任」按的键
 */
const SPECS = {
  claude: {
    edit: (dir, text) => ({ name: 'Write', input: { file_path: path.join(dir, FILE), content: text } }),
    allow: ['--allowedTools=Write'],
  },
  codex: {
    edit: (_dir, text) => ({
      name: 'apply_patch',
      input: `*** Begin Patch\n*** Add File: ${FILE}\n+${text.trimEnd()}\n*** End Patch\n`,
    }),
    allow: ['-c', 'sandbox_mode="workspace-write"'],
    trust: { config: '.codex/config.toml', skip: '--dangerously-bypass-hook-trust', keys: ['Down', 'Enter'] },
  },
}

/** kind 是现在核对的 CLI，model 是起它用的模型。第一条挂上，后面几条都靠它挂着（顺序不能换），最后一条卸下 */
export function guardFacts(kind, model) {
  const spec = SPECS[kind]
  const { trust } = spec
  const tail = (b) => JSON.stringify((b.messages ?? b.input).slice(-4))
  const read = (ctx, f) =>
    existsSync(path.join(ctx.homeDir, f)) ? readFileSync(path.join(ctx.homeDir, f), 'utf8') : ''
  const rowOf = (s) => s.agents.find((a) => a.cli === kind)

  let mounted
  async function mount(ctx) {
    if (mounted) return mounted
    const { call, panel } = ctx
    await call('POST', `/projects/${panel.project.id}/lessons`, { title: LESSON, rule: '先看说明再改', paths: [FILE] })
    await call('PUT', '/custom-tools', {
      scope: 'global',
      tool: {
        id: 'guard-check',
        name: '核对用的检查',
        run: {
          command: 'node {{script}} {{file}}',
          script: {
            ext: 'mjs',
            text: `import { readFileSync } from 'node:fs'\nconst bad = readFileSync(process.argv[2], 'utf8').includes('bad')\nif (bad) console.log('${FILE}:1: GUARD_REPORT_' + (40 + 2))\nprocess.exitCode = bad ? 1 : 0`,
          },
        },
        params: [{ name: 'file', type: 'path', required: true }],
        effect: 'read',
        output: { errorPattern: '^(?<file>[^:]+):(?<line>\\d+): (?<msg>.*)$' },
        role: { kind: 'verify', paths: [FILE] },
      },
    })
    const before = trust && read(ctx, trust.config)
    const row = rowOf(await call('POST', '/mounts/mount', { cli: kind }))
    if (row.status !== 'mounted') throw new Error(`挂上后检查没过：${JSON.stringify(row.problems)}`)
    if (!row.checked.some((id) => id.startsWith('hook:'))) throw new Error('自动保护没勾上，这组核对不算数')
    return (mounted = { before })
  }

  /** 不开界面说一句，让模型写一次那个文件；返回它发给模型的请求 */
  async function say(ctx, more = [], text = 'bad\n') {
    rmSync(path.join(ctx.projectDir, FILE), { force: true })
    const from = ctx.panel.requests().length
    ctx.script.outside = [spec.edit(ctx.projectDir, text)]
    const one = ONE_SHOT[kind]({ port: ctx.panel.port, model, text: `${OUTSIDE} 改一下` })
    const at = { cwd: ctx.projectDir, home: ctx.homeDir }
    const r = await runCli(kind, { ...one, args: [...one.args, ...spec.allow, ...more] }, at)
    const sent = ctx.panel
      .requests()
      .slice(from)
      .filter((b) => JSON.stringify(b).includes(OUTSIDE) && toolsOf(b).length > 1)
    if (r.code !== 0 || !sent.length) throw new Error(`起不来（退出码 ${r.code}）：${r.out.trim().slice(-600)}`)
    if (!existsSync(path.join(ctx.projectDir, FILE))) throw new Error(`文件没写成：${tail(sent.at(-1)).slice(-800)}`)
    return sent
  }
  /** 改文件前带的教训、结束前推回去的报错，模型各看到没有 */
  const seen = (sent) => ({ lesson: tail(sent[1] ?? {}).includes(LESSON), report: tail(sent.at(-1)).includes(REPORT) })
  const expectSeen = (sent) => {
    const { lesson, report } = seen(sent)
    if (!lesson) throw new Error(`改文件之前说的话没到模型面前：${tail(sent.at(-1)).slice(-800)}`)
    if (!report) throw new Error(`结束前没拦住，报错没推回去：${tail(sent.at(-1)).slice(-800)}`)
  }

  const facts = [
    {
      what: '自动保护挂到面板外：改文件前、结束前会跑面板的钩子，说的话到得了模型面前，拦得住一次',
      where:
        'shared/clis/*.json 的 hooks（原生事件、输入输出的样子）和 mount.pointers 里钩子那几项；钩子程序是 server/external/hook/main.ts',
      check: async (ctx) => {
        await mount(ctx)
        const sent = await say(ctx, trust ? [trust.skip] : [])
        expectSeen(sent)
        return `教训、检查的报错都收到了，一共 ${sent.length} 次请求`
      },
    },
  ]
  if (trust)
    facts.push({
      what: '自动保护没点信任时一个都不跑；界面上点一次全部信任就跑，记的地方和面板认的一样',
      where:
        'shared/clis/codex.json 里 hook-tables 的 trust（记在哪张表、键怎么写）；提示的话在 shared/mounts/ 的 untrusted',
      check: async (ctx) => {
        await mount(ctx)
        const none = seen(await say(ctx))
        if (none.lesson || none.report) throw new Error('没点信任也跑了')
        const problems = async () => rowOf(await ctx.call('GET', '/mounts')).problems.map((p) => p.code)
        if (!(await problems()).includes('untrusted')) throw new Error('面板没提醒要点信任')
        if (!hasTmux()) return '没点信任时不跑；这台机器没有 tmux，点信任那一半没核对'
        const to = TO_MODEL[kind]({ port: ctx.panel.port, model })
        const ui = await openTui(kind, {
          home: ctx.homeDir,
          cwd: ctx.projectDir,
          text: `${OUTSIDE} 看一下`,
          args: to.args,
          env: to.env,
        })
        try {
          await ui.until(/Hooks need review/i, { what: '审查钩子的窗口' })
          await ui.keys(...trust.keys)
          await ctx.waitFor(async () => !(await problems()).includes('untrusted'), {
            timeout: 20_000,
            label: '面板认出点过信任了',
          })
        } catch (e) {
          throw new Error(`${e.message}\n${ui.screen().slice(-1500)}\n${read(ctx, trust.config).slice(-1200)}`)
        } finally {
          ui.close()
        }
        expectSeen(await say(ctx))
        return '不点不跑；点了以后面板认得出来，也真的跑了'
      },
    })
  // 排在点过信任以后：没点的时候本来就不跑，核不出来
  facts.push({
    what: '自动保护在面板自己起它时不会再跑一遍，说的话只有一份',
    where:
      'server/mounts/panel-off.ts（插件整个关掉）；关不掉的靠钩子程序认 AGENT_PANEL_RUN（server/external/hook/main.ts）',
    check: async (ctx) => {
      await mount(ctx)
      rmSync(path.join(ctx.projectDir, FILE), { force: true })
      const chat = ctx.panel.talk({ model })
      await chat.say('先说一句')
      ctx.script.tools = [spec.edit(ctx.projectDir, 'good\n')]
      const r = await chat.say('改一下')
      const n = count(JSON.stringify((r.sent.at(-1).messages ?? r.sent.at(-1).input).slice(-6)), LESSON)
      if (n !== 1) throw new Error(n ? `同一条教训说了 ${n} 遍` : '面板自己的钩子也没说，这条核对不算数')
      return '只有面板自己的那一份'
    },
  })
  facts.push({
    what: '自动保护卸下以后，配置里不留钩子和信任记录，照常启动',
    where: 'server/mounts/edit/toml-items.ts（怎么撤）、server/mounts/dir/layouts.ts',
    check: async (ctx) => {
      const { before } = await mount(ctx)
      await ctx.call('POST', '/mounts/unmount', { cli: kind })
      const now = trust ? read(ctx, trust.config) : ''
      if (/hooks|hook\.mjs/.test(now)) throw new Error(`还留着：${now.slice(-800)}`)
      if (trust && !now.startsWith(before.trimEnd())) throw new Error(`用户原来写的变了：${now.slice(0, 800)}`)
      const left = seen(await say(ctx))
      if (left.lesson || left.report) throw new Error('卸下以后还在跑')
      return '没有了'
    },
  })
  return facts
}
