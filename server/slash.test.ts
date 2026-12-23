import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { resolveProposal } from '../shared/assist.ts'

// 数据目录和用户目录都换成临时的：DATA_DIR 在导入时就定了，所以先设环境变量再动态导入
const home = await mkdtemp(path.join(os.tmpdir(), 'slash-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.env.AGENT_PANEL_DATA = path.join(home, '.agent-panel')
const { expandSlash, listCommands, nextSlash } = await import('./slash.ts')
const { writeLibrary, listLibrary } = await import('./library.ts')
const { ALL_AGENTS } = await import('../shared/commands.ts')

await writeLibrary(
  ALL_AGENTS,
  'command',
  'changelog',
  '---\ndescription: 整理更新说明\nargument-hint: [起点]\n---\n从 $ARGUMENTS 开始整理更新说明。\n',
  true,
)
await mkdir(path.join(home, '.claude', 'commands'), { recursive: true })
await writeFile(
  path.join(home, '.claude', 'commands', 'commit.md'),
  '---\ndescription: 我自己的提交\n---\n按我的习惯提交\n',
)

test('「所有 Agent」的命令出现在每个 CLI 的菜单里', async () => {
  for (const cli of ['claude', 'pi']) {
    const list = await listCommands(cli, '')
    const c = list.find((x) => x.name === 'changelog')
    assert.equal(c?.kind, 'command', cli)
    assert.equal(c?.hint, '[起点]')
  }
  const lib = await listLibrary('command')
  assert.ok(lib.some((i) => i.cli === ALL_AGENTS && i.name === 'changelog'))
})

test('「所有 Agent」的命令由面板展开，Claude Code 也一样', async () => {
  const want = '从 v1.2 开始整理更新说明。'
  assert.equal(await expandSlash('/changelog v1.2', 'claude', '', true), want)
  assert.equal(await expandSlash('/changelog v1.2', 'pi', '', false), want)
})

test('内置命令：CLI 自己有的原样发，没有的由面板展开', async () => {
  assert.equal(await expandSlash('/init', 'claude', '', true), '/init')
  assert.match(await expandSlash('/init', 'pi', '', false), /AGENTS\.md/)
  assert.match(await expandSlash('/security-review', 'pi', '', false), /安全审查/)
  const fix = await expandSlash('/fix 登录后白屏', 'claude', '', true)
  assert.match(fix, /## 问题\n登录后白屏$/)
  // 没写参数：去掉空的「问题」小节，范围换成默认说法
  assert.doesNotMatch(await expandSlash('/fix', 'pi', '', false), /## 问题/)
  assert.match(await expandSlash('/test', 'pi', '', false), /给最近的改动/)
})

test('CLI 自己的同名命令优先于内置命令', async () => {
  // Claude Code 自己认识，原样发
  assert.equal(await expandSlash('/commit', 'claude', '', true), '/commit')
  // 续接的会话里（native 为 false）展开成它自己的命令，而不是内置的 /commit
  assert.equal(await expandSlash('/commit', 'claude', '', false), '按我的习惯提交')
})

test('不认识的命令原样发出', async () => {
  assert.equal(await expandSlash('/nope 1', 'pi', '', false), '/nope 1')
})

test('AI 创建命令：校验 front matter、命令名不和内置的重名', () => {
  const ctx = { agents: [], categories: [], workflows: [], subject: { taken: 'changelog' } }
  const ok = resolveProposal(
    'command',
    { name: 'fix-issue', content: '---\ndescription: 修 issue\n---\n修复 issue $1' },
    ctx,
  )
  assert.equal(ok.proposal?.kind, 'command')
  assert.match(
    resolveProposal('command', { name: 'commit', content: '---\ndescription: x\n---\ny' }, ctx).error ?? '',
    /commit/,
  )
  assert.match(
    resolveProposal('command', { name: 'changelog', content: '---\ndescription: x\n---\ny' }, ctx).error ?? '',
    /changelog/,
  )
  assert.ok(resolveProposal('command', { name: 'a', content: '没有 front matter' }, ctx).error)
  assert.ok(resolveProposal('command', { name: 'a', content: '---\ndescription: x\n---\n' }, ctx).error)
})

test('按对话写法不同的内置命令由调用方展开：用户自己有同名命令时还是用他的', async () => {
  const builtin = (name: string, args: string) => (name === 'review' ? `派评审：${args}` : undefined)
  assert.equal(await expandSlash('/review dev', 'claude', '', true, undefined, builtin), '派评审：dev')
  assert.match(await expandSlash('/explain 登录', 'claude', '', true, undefined, builtin), /登录/)
  await writeLibrary(
    ALL_AGENTS,
    'command',
    'review',
    '---\ndescription: 我的审查\n---\n按我的清单审查 $ARGUMENTS\n',
    true,
  )
  const mine = await expandSlash('/review dev', 'claude', '', true, undefined, builtin)
  assert.match(mine, /按我的清单审查 dev/)
})

test('CLI 留着等下一句时发来的「/命令」：面板的照样展开、带上状态段落，CLI 自己认得的原样交', async () => {
  let asked = 0
  const next = async (x: string) => {
    asked++
    return `## 用户这次的消息\n${x}\n\n## 计划进度\n第 2 步`
  }
  const claude = { cli: 'claude', cwd: '', native: true }
  const got = await nextSlash('/explain 登录流程', claude, next)
  assert.match(got, /^## 用户这次的消息\n/)
  assert.match(got, /登录流程/)
  assert.doesNotMatch(got, /\/explain/, '面板的内置命令 CLI 不认识，不能原样交')
  assert.match(got, /## 计划进度\n第 2 步$/)
  assert.match(await nextSlash('/changelog v1.2', { ...claude, cli: 'pi', native: false }, next), /从 v1\.2 开始/)
  asked = 0
  // 用户目录里自己的命令、它的内置命令：整句原样才认，前面不能有别的
  assert.equal(await nextSlash('/commit', claude, next), '/commit')
  assert.equal(await nextSlash('/init', claude, next), '/init')
  assert.equal(await nextSlash('/没有这个命令', claude, next), '/没有这个命令')
  assert.equal(asked, 0)
})
