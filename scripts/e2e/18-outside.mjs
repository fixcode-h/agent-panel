/**
 * 守护测试：面板不往「面板外」放东西（ADR 0104）。
 * 主目录是临时的（见 harness.mjs），四个 CLI 各跑一轮对话——带全局说明、每轮都带的技能、钩子、面板的工具服务，
 * 先用账号、再用自定义 API——跑完主目录里多出或改动的文件，必须都在「外写清单」（shared/cli/outside.ts，
 * 从 CLI 定义算出来）里，并且面板记了账。以后谁再加一处往 CLI 目录写的代码，这里直接红。
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs）。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { runShard } from './harness.mjs'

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

await runShard('面板不往面板外放东西', async (api) => {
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
  for (const f of [
    '.claude/CLAUDE.md',
    '.codex/AGENTS.md',
    '.pi/agent/AGENTS.md',
    '.commandcode/AGENTS.md',
    '.agents/skills',
  ])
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

  // ---- 挂载到 Agent（ADR 0108）：用户点了才写，只动那一个全局说明文件，记账；卸下后和挂载前一模一样 ----
  before = snapshot(homeDir)
  await call('POST', '/mounts/mount', { cli: 'codex' })
  diff = changed(before, snapshot(homeDir)).filter((f) => !NOT_PANEL.some((re) => re.test(f)))
  assert.deepEqual(diff, ['.codex/AGENTS.md'], `挂载到 Codex 只该动它的全局说明：${diff.join('、')}`)
  const mounted = ledger()[path.join(homeDir, '.codex/AGENTS.md')]
  assert.equal(mounted?.what, 'global-doc', '挂载写的那个文件记了账')
  const doc = readFileSync(path.join(homeDir, '.codex/AGENTS.md'), 'utf8')
  assert.match(
    doc,
    /agent-panel:start[\s\S]*shared\/AGENTS\.md[\s\S]*agent-panel:end/,
    '写进去的是指到面板目录的那一段',
  )
  assert.ok(existsSync(path.join(dataDir, 'shared/AGENTS.md')), '面板目录里的 AGENTS.md 生成了')
  // 面板里的对话照常跑：挂载了的 Agent 系统提示词里多一句「跳过那一段」，不重复读
  await round('codex', '挂载之后用 codex 再看一下')
  await call('POST', '/mounts/unmount', { cli: 'codex' })
  diff = changed(before, snapshot(homeDir)).filter((f) => !NOT_PANEL.some((re) => re.test(f)))
  assert.deepEqual(diff, [], `卸下后主目录应该和挂载前一样：${diff.join('、')}`)
  assert.ok(!existsSync(path.join(homeDir, '.codex/AGENTS.md')), '只有面板那一段的文件卸下后删掉')
  step('挂载到 Agent：只写那一个全局说明并记账，卸下后和挂载前一模一样')
})
