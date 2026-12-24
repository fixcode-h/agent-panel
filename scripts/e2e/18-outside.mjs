/**
 * 守护测试：面板不往「面板外」放东西（ADR 0104）。
 * 主目录是临时的（见 harness.mjs），四个 CLI 各跑一轮对话——带全局说明、每轮都带的技能、钩子、面板的工具服务，
 * 先用账号、再用自定义 API——跑完主目录里多出或改动的文件，必须都在「外写清单」（shared/cli/outside.ts，
 * 从 CLI 定义算出来）里，并且面板记了账。以后谁再加一处往 CLI 目录写的代码，这里直接红。
 * 最后是「挂载到 Agent」（ADR 0113）：只写那几处、都记账，卸下后每个文件、链接、目录和挂载前逐字相同
 * （自动保护的钩子在 Codex 里点过信任也一样，ADR 0115）；
 * 从旧版本带过来的旧挂载升级后一处不动，用户点了才换成新的。
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs）。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { runShard } from './harness.mjs'
import { mountedServer } from './outside-cli.mjs'

/** 目录下所有文件的内容指纹（相对路径 → sha1） */
function snapshot(dir) {
  const out = new Map()
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name)
      const st = statSync(p, { throwIfNoEntry: false })
      if (!st) continue
      if (st.isDirectory()) walk(p)
      else
        out.set(path.relative(dir, p).replaceAll('\\', '/'), createHash('sha1').update(readFileSync(p)).digest('hex'))
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}
/**
 * 各 Agent 目录下现在有的全部东西：文件是原文，目录和链接写成记号。「卸下后逐字相同」要连空目录、链接一起比，
 * 上面那个快照会跟着链接走进去，也看不到空目录
 */
function agentTree(home) {
  const out = {}
  const walk = (rel) => {
    const p = path.join(home, rel)
    const st = lstatSync(p)
    if (st.isSymbolicLink()) out[rel] = `-> ${readlinkSync(p)}`
    else if (st.isDirectory()) {
      out[`${rel}/`] = ''
      for (const name of readdirSync(p)) walk(`${rel}/${name}`)
    } else out[rel] = readFileSync(p, 'utf8')
  }
  for (const d of ['.claude', '.claude.json', '.codex', '.agents', '.pi', '.commandcode'])
    if (existsSync(path.join(home, d))) walk(d)
  return Object.fromEntries(Object.entries(out).filter(([f]) => !NOT_PANEL.some((re) => re.test(f))))
}
const changed = (before, after) => [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f)

/**
 * 不是面板写的：假 CLI 自己在主目录里记的东西（真的 CLI 也会在自己的目录里存会话），npm 的日志目录
 * （面板检测 CLI 版本时调 npm，npm 自己建 ~/.npm/_logs），以及 gh 命令自己的状态（CI 上装着 gh，面板查 PR 时调它，
 * 它在 ~/.local/state/gh 记设备号；2026-12-16 CI 上红过一次）。这些都不在任何 CLI 的目录里
 */
const NOT_PANEL = [
  /^\.npm\//,
  /^\.fake-cli\//,
  /^\.local\/state\/gh\//,
  /^\.config\/gh\//,
  /(^|\/)sessions?\//,
  /\.jsonl$/,
]

// 旧版本（ADR 0108）往 Codex 的全局说明里写的那一段：原来的内容在前面，中间空一行
const CODEX_MINE = '# 我的约定\n\n用中文回答。\n'
const oldBlock = (dataDir) =>
  [
    '<!-- agent-panel:start 由 Agent 面板的「挂载到 Agent」写入，卸下时删除，不要手改这一段 -->',
    '## Agent 面板的通用约定和技能',
    '',
    '开始任何任务之前，先读下面这个文件，并照里面的约定做：',
    '',
    `\`${dataDir}/shared/AGENTS.md\``,
    '',
    '文件里还有一份技能索引：任务符合某个技能的「什么时候用」时，再去读它指向的 SKILL.md。',
    '<!-- agent-panel:end -->',
  ].join('\n')

/** 旧版本留下的：Codex 挂着旧的那一段，用户关掉过一个技能 */
function leaveOldMount({ dataDir, homeDir }) {
  const file = path.join(homeDir, '.codex/AGENTS.md')
  const block = oldBlock(dataDir)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${CODEX_MINE}\n${block}\n`)
  mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  const hash = createHash('sha256').update(block).digest('hex')
  const at = '2026-12-18T00:00:00.000Z'
  writeFileSync(
    path.join(dataDir, 'config/agent-mounts.json'),
    JSON.stringify({ codex: { file, hash, style: 'pointer', at, pad: 1 } }),
  )
  writeFileSync(path.join(dataDir, 'config/shared-doc.json'), JSON.stringify({ skillsOff: ['lua-code-style'] }))
}

/** 挂载到 Agent（ADR 0113）：旧挂载升级后的样子、换成新的、挂着时面板里照常跑、改勾选、全部卸下 */
async function mountSteps({ call, calls, step, homeDir, dataDir, round, ledger }) {
  const read = (f) => readFileSync(path.join(homeDir, f), 'utf8')
  const mount = path.join(dataDir, 'mount')
  const row = (st, cli) => st.agents.find((a) => a.cli === cli)
  const differs = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort()

  // 升级上来：旧的那一段一个字没动、继续有效；页面上标成旧挂法，并列出换过去会少掉的技能
  const old = row(await call('GET', '/mounts'), 'codex')
  assert.equal(old.status, 'legacy')
  assert.equal(read('.codex/AGENTS.md'), `${CODEX_MINE}\n${oldBlock(dataDir)}\n`, '用户没点之前不改 Agent 的配置')
  assert.ok(existsSync(path.join(dataDir, 'shared/AGENTS.md')), '旧的那一段指着的文件照常更新')
  assert.ok(old.lost.includes('grilling'), `默认不带、以前能读到的要列出来：${old.lost.join('、')}`)
  assert.ok(!old.lost.includes('lua-code-style') && !old.checked.includes('skill:lua-code-style'), '以前关掉的还是关着')
  step('旧挂载升级后一处不动，标成旧挂法，以前关掉的技能还是关着')

  /** Codex 在用户点了信任以后自己记的一笔：键里是配置的路径、哪个事件、这个事件的第几组 */
  const toml = path.join(homeDir, '.codex/config.toml')
  const trusted = (event, group) =>
    `\n[hooks.state."${toml}:${event}:${group}:0"]\ntrusted_hash = "sha256:${event}${group}"\n`
  const myHook = '[[hooks.Stop]]\n\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "mine"\n'
  // 用户自己的配置：各种换行、缩进、没有结尾换行，都要原样回来；自己也有一个信任过的钩子
  const own = {
    '.claude/CLAUDE.md': '# 我自己的约定',
    '.claude/settings.json': '{\r\n    "model": "opus",\r\n    "permissions": { "allow": ["Bash(ls:*)"] }\r\n}\r\n',
    '.codex/config.toml': `# 我的\nmodel = "gpt-5"\n\n\n${myHook}\n[hooks.state]\n${trusted('stop', 0)}\n[projects."/w"]\ntrust_level = "trusted"`,
    '.agents/skills/mine/SKILL.md': '---\nname: mine\ndescription: 我自己的技能\n---\n',
  }
  for (const [f, text] of Object.entries(own)) {
    mkdirSync(path.dirname(path.join(homeDir, f)), { recursive: true })
    writeFileSync(path.join(homeDir, f), text)
  }
  const server = { name: 'docs', transport: 'stdio', command: 'node', args: ['x.mjs'], env: {}, url: '', headers: {} }
  await call('PUT', '/mcp-tools/docs', { mode: 'create', server, clis: [] })
  const before = agentTree(homeDir)
  await call('POST', '/mounts/mount', { cli: 'claude' })
  const st = await call('POST', '/mounts/mount', { cli: 'codex', picks: { 'mcp:docs': true, 'skill:grilling': true } })
  assert.deepEqual([row(st, 'claude').status, row(st, 'codex').status], ['mounted', 'mounted'])
  const mounted = agentTree(homeDir)
  const touched = differs(before, mounted)
  assert.deepEqual(touched, [
    '.agents/skills/agent-panel',
    '.claude/CLAUDE.md',
    '.claude/settings.json',
    '.codex/AGENTS.md',
    '.codex/config.toml',
  ])
  for (const f of touched) assert.equal(ledger()[path.join(homeDir, f)]?.what, 'mount', `${f} 记了账`)

  // 写进去的只是指向，指着的东西都在；路径里没有版本号，面板升级不用重新挂
  const settings = JSON.parse(read('.claude/settings.json'))
  const market = settings.extraKnownMarketplaces['agent-panel'].source.path
  assert.equal(market, path.join(mount, 'claude'))
  assert.equal(settings.enabledPlugins['agent-panel@agent-panel'], true)
  assert.equal(settings.model, 'opus')
  assert.ok(existsSync(path.join(market, '.claude-plugin/marketplace.json')))
  assert.ok(existsSync(path.join(market, 'agent-panel/skills/project-vcs/SKILL.md')))
  const skills = readdirSync(path.join(homeDir, '.agents/skills/agent-panel'))
  assert.ok(skills.includes('grilling') && !skills.includes('lua-code-style'), `挂载前勾回来的带上了：${skills}`)
  assert.ok(read('.codex/config.toml').startsWith(own['.codex/config.toml']))
  assert.match(read('.codex/config.toml'), /\[mcp_servers\.docs\][\s\S]*env_vars = \["AGENT_PANEL_RUN"\]/)
  // 面板的工具（ADR 0114）：勾几组都只有一条，指着挂载目录里的转接程序；凭据单独放、只有自己能读，不进 Agent 的配置
  const tools = Object.fromEntries(['claude', 'codex'].map((cli) => [cli, mountedServer(cli, { dataDir, homeDir })]))
  for (const [cli, { args }] of Object.entries(tools)) assert.deepEqual(args, [`${mount}/bridge.mjs`, '--agent', cli])
  assert.equal(read('.codex/config.toml').match(/^\[mcp_servers\.panel-tools\]$/gm).length, 1)
  assert.match(read('.claude/settings.json'), /mcp__plugin_agent-panel_panel-tools/, '放行了，不用每次点允许')
  const keys = ['claude', 'codex'].map((cli) => path.join(mount, `keys/${cli}.json`))
  for (const f of keys) {
    assert.equal(statSync(f).mode & 0o777, 0o600)
    const { key } = JSON.parse(readFileSync(f, 'utf8'))
    for (const [file, text] of Object.entries(mounted)) assert.ok(!text.includes(key), `${file} 里有凭据`)
  }
  // 自动保护（ADR 0115）：两家起的是同一个程序、同样三件事。Codex 的写在它的配置里，要用户点一次信任才跑，先提醒
  const events = ['tool.before', 'tool.after', 'turn.beforeEnd']
  const commands = (cli) => events.map((ev) => `node "${mount}/hook.mjs" --agent ${cli} --event ${ev}`)
  const { hooks } = JSON.parse(readFileSync(path.join(market, 'agent-panel/hooks/hooks.json'), 'utf8'))
  assert.deepEqual([...new Set(Object.values(hooks).map((g) => g[0].hooks[0].command))], commands('claude'))
  const hookLines = [...read('.codex/config.toml').matchAll(/^command = (".*hook\.mjs.*")$/gm)]
  assert.deepEqual(
    hookLines.map((m) => JSON.parse(m[1])),
    commands('codex'),
  )
  assert.ok(existsSync(path.join(mount, 'hook.mjs')))
  assert.deepEqual(
    row(st, 'codex').problems.map((p) => p.code),
    ['untrusted'],
  )
  const doc = read('.codex/AGENTS.md')
  assert.ok(doc.startsWith(CODEX_MINE) && doc.includes(`${mount}/codex/AGENTS.md`) && !doc.includes('shared/AGENTS.md'))
  assert.match(doc, /`\$grilling`：/, 'Codex 的技能清单不带说明，指引里要有什么时候用哪个')
  for (const f of touched) if (f !== touched[0]) assert.ok(!read(f).includes('0.11.5'), `${f} 里不该有面板的版本号`)
  step('挂载到 Claude Code 和 Codex：只写了那五处指向并记账，旧的那一段换成新的')

  // 面板里的对话照常跑：挂载的那一份关掉，Agent 的配置不动
  await round('claude', '挂着的时候用 claude 看一下')
  await round('codex', '挂着的时候用 codex 看一下')
  const argsOf = (kind) =>
    calls()
      .findLast((c) => c.kind === kind && c.args.length)
      .args.join(' ')
  assert.match(argsOf('codex'), /skills\.config=\[.*agent-panel\/grilling\/SKILL\.md/, '挂进去的技能在面板里关掉')
  assert.match(argsOf('codex'), /mcp_servers\.panel-tools\.enabled=false/, '面板的工具已经直接给了，不出第二套')
  assert.match(argsOf('claude'), /--settings /, '用启动设置关掉挂进去的插件')
  assert.deepEqual(agentTree(homeDir), mounted, '面板里跑一轮不动 Agent 的配置')
  // 改勾选只换挂载目录里的内容
  await call('PUT', '/mounts/picks', { cli: 'claude', set: { 'skill:project-vcs': false } })
  assert.ok(!existsSync(path.join(market, 'agent-panel/skills/project-vcs')), '取消勾选的技能目录删掉')
  assert.deepEqual(agentTree(homeDir), mounted, '改勾选不动 Agent 的配置')
  step('挂着时面板里照常跑、不重复带；改勾选只换挂载目录')

  // Codex 自己会往配置后面加东西：点了信任记一笔（用户自己有一组 Stop，我们的是第二组）、界面设置。
  // 卸下时我们的几张表和那几笔信任撤掉，用户自己的、界面设置留着
  const TUI = '\n[tui]\nnotifications = false\n'
  const trust = trusted('pre_tool_use', 0) + trusted('post_tool_use', 0) + trusted('stop', 1)
  writeFileSync(toml, read('.codex/config.toml') + trust + TUI)
  const after = row(await call('GET', '/mounts'), 'codex')
  assert.deepEqual([after.status, after.problems], ['mounted', []], '信任过了就不再提醒')
  await call('POST', '/mounts/unmount-all')
  assert.ok(read('.codex/config.toml').endsWith(TUI), read('.codex/config.toml'))
  writeFileSync(toml, read('.codex/config.toml').slice(0, -TUI.length))
  assert.deepEqual(agentTree(homeDir), { ...before, '.codex/AGENTS.md': CODEX_MINE }, '全部卸下后逐字相同')
  assert.deepEqual([existsSync(path.join(mount, 'claude')), existsSync(path.join(mount, 'codex'))], [false, false])
  for (const f of keys) assert.ok(!existsSync(f), `卸下后凭据要删掉：${f}`)
  // 没有新挂法的 Agent 照旧只写一段文字指路，卸下后不留文件
  await call('POST', '/mounts/mount', { cli: 'pi' })
  const pi = differs(before, agentTree(homeDir)).filter((f) => !f.endsWith('/'))
  assert.deepEqual(pi, ['.codex/AGENTS.md', '.pi/agent/AGENTS.md'])
  assert.equal(ledger()[path.join(homeDir, '.pi/agent/AGENTS.md')]?.what, 'global-doc')
  await call('POST', '/mounts/unmount', { cli: 'pi' })
  assert.deepEqual(differs(before, agentTree(homeDir)), ['.codex/AGENTS.md'], '连新建的目录也不留')
  step('卸下：每个文件、链接、目录和挂载前逐字相同')
}

await runShard(
  '面板不往面板外放东西',
  async (api) => {
    const { call, waitDone, step, setupBase, homeDir, dataDir, projectDir } = api
    const { project, settings } = await setupBase()
    // 全局说明：保存后每轮随系统提示词带，不写进 CLI 的全局文件
    await call('POST', '/deploy/run', {
      agentsMd: '# 守护测试的全局说明\n',
      clis: ['claude', 'codex', 'pi', 'commandcode'],
    })
    const CLIS = ['claude', 'codex', 'pi', 'commandcode']
    const round = async (cli, prompt) => {
      const t = await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: '', cli, prompt })
      return waitDone(t.id, 40000)
    }
    const ledger = () => {
      const f = path.join(dataDir, 'config/outside-writes.json')
      return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}
    }

    // ---- 账号方式：四个 CLI 各一轮，主目录里不该有任何面板写的东西 ----
    let before = snapshot(homeDir)
    const projBefore = snapshot(projectDir)
    for (const cli of CLIS) await round(cli, `用 ${cli} 看一下这个项目`)
    let diff = changed(before, snapshot(homeDir)).filter((f) => !NOT_PANEL.some((re) => re.test(f)))
    assert.deepEqual(diff, [], `账号方式跑一轮，主目录里多了或改了：${diff.join('、')}`)
    assert.deepEqual(Object.keys(ledger()), [], '没有外写，账本是空的')
    // Codex 那份是旧挂载留下的（见 leaveOldMount），上面核对过没动
    for (const f of ['.claude/CLAUDE.md', '.pi/agent/AGENTS.md', '.commandcode/AGENTS.md', '.agents/skills'])
      assert.ok(!existsSync(path.join(homeDir, f)), `没有往 ${f} 放全局说明或技能`)
    assert.ok(!existsSync(path.join(homeDir, '.codex/config.toml')), '没有往 Codex 的配置里写钩子信任')
    // 项目目录：Command Code 的面板工具服务执行期间写 .mcp.json，执行完要还原，不留下
    const projDiff = changed(projBefore, snapshot(projectDir)).filter((f) =>
      /(^|\/)\.mcp\.json$|^\.commandcode\//.test(f),
    )
    assert.deepEqual(projDiff, [], `项目里留下了面板的配置：${projDiff.join('、')}`)
    step('账号方式：四个 CLI 各跑一轮，主目录和项目里没有留下面板的东西')

    // ---- 自定义 API：只有「只认配置文件」的 CLI（Pi、Command Code）会写，而且写的都记了账、不含密钥 ----
    const KEY = 'sk-guard-outside-0001'
    before = snapshot(homeDir)
    await call('PUT', '/settings', {
      ...settings,
      apis: [
        {
          id: 'g1',
          name: '守护接口',
          provider: 'guard',
          protocol: 'openai-chat',
          baseUrl: 'https://guard.example/v1',
          apiKey: KEY,
          authHeader: 'bearer',
          models: ['g-1'],
        },
        {
          id: 'g2',
          name: '守护 Claude',
          provider: 'guard-claude',
          protocol: 'anthropic',
          baseUrl: 'https://guard.example',
          apiKey: KEY,
          authHeader: 'bearer',
          models: ['g-c'],
        },
        {
          id: 'g3',
          name: '守护 Codex',
          provider: 'guard-codex',
          protocol: 'openai-responses',
          baseUrl: 'https://guard.example/v1',
          apiKey: KEY,
          authHeader: 'bearer',
          models: ['g-x'],
        },
      ],
      clis: {
        ...settings.clis,
        claude: { ...settings.clis.claude, authMode: 'api', apiId: 'g2', defaultModel: 'g-c' },
        codex: { ...settings.clis.codex, authMode: 'api', apiId: 'g3', defaultModel: 'g-x' },
        pi: { ...settings.clis.pi, authMode: 'api', apiId: 'g1', defaultModel: 'g-1' },
        commandcode: { ...settings.clis.commandcode, authMode: 'api', apiId: 'g1', defaultModel: 'g-1' },
      },
    })
    for (const cli of CLIS) await round(cli, `用 ${cli} 的自定义 API 看一下`)
    const after = snapshot(homeDir)
    diff = changed(before, after).filter((f) => !NOT_PANEL.some((re) => re.test(f)))
    const book = ledger()
    const noted = new Set(Object.keys(book).map((f) => path.relative(homeDir, f).replaceAll('\\', '/')))
    const unbooked = diff.filter((f) => !noted.has(f))
    assert.deepEqual(unbooked, [], `自定义 API 跑一轮，主目录里有没记账的改动：${unbooked.join('、')}`)
    // Claude Code、Codex 的 API 全走参数和环境变量，Pi 的经扩展带（模型表在面板自己的目录里）：它们的目录一个文件都不该动
    const wrong = diff.filter((f) => /^\.claude|^\.codex|^\.pi\//.test(f))
    assert.deepEqual(wrong, [], `Claude Code / Codex / Pi 用自定义 API 不该写配置：${wrong.join('、')}`)
    for (const e of Object.values(book))
      assert.equal(e.what, 'api-config', `这一段只该有自定义 API 的外写：${JSON.stringify(e)}`)
    // 只剩 Command Code：它的自定义接口只认 ~/.commandcode/providers.json
    assert.deepEqual([...new Set(Object.values(book).map((e) => e.cli))], ['commandcode'])
    // 写进去的配置里没有密钥：只有环境变量的名字
    for (const f of diff) assert.ok(!readFileSync(path.join(homeDir, f), 'utf8').includes(KEY), `${f} 里有明文密钥`)
    step('自定义 API：只有 Command Code 写了自己的配置，记了账，没有明文密钥；Pi 的写在面板目录里')

    await mountSteps({ ...api, round, ledger })
  },
  { beforeStart: leaveOldMount },
)
