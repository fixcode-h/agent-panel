/**
 * 「挂载到 Agent」（ADR 0108）：只往 Agent 的全局说明文件里写一个标记块，技能和约定都留在面板目录；
 * 卸下后文件和挂载前一模一样；块被手改过时不擅自动它；写的每个文件都进外写的账。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-mounts-'))
process.env.AGENT_PANEL_DIR = path.join(home, '.agent-panel')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { applyMountBlock, removeMountBlock, mountBlock, findMountBlock } = await import('../../shared/mounts/block.ts')
const { mountAgent, mountRows, unmountAgent, unmountAll, isMounted } = await import('./index.ts')
const { readOutsideLedger } = await import('../cli/outside.ts')
const { sharedDocPath } = await import('../shared-doc/index.ts')

const claudeMd = path.join(home, '.claude/CLAUDE.md')
const codexMd = path.join(home, '.codex/AGENTS.md')
const row = async (cli: string) => (await mountRows()).find((r) => r.cli === cli)!

test('标记块：接在末尾、原位换、删掉后和原文一模一样（有没有结尾换行、空文件都一样）', () => {
  const block = mountBlock({ docPath: '/d/shared/AGENTS.md' })
  for (const before of ['', '# 我的约定\n', '# 我的约定', '# 我的约定\n\n\n']) {
    const a = applyMountBlock(before, block)
    assert.ok(a.text.endsWith(`${block}\n`))
    assert.ok(a.text.startsWith(before))
    assert.equal(removeMountBlock(a.text, a.pad), before)
    // 再挂一次是原位换，不会出现两个块
    const again = applyMountBlock(a.text, mountBlock({ docPath: '/e/shared/AGENTS.md' }))
    assert.equal(again.text.match(/agent-panel:start/g)?.length, 1)
    assert.match(again.text, /\/e\/shared/)
    // 用户之后在块后面加的内容留着
    assert.equal(removeMountBlock(`${a.text}\n## 后加的\n`, a.pad), `${before}\n## 后加的\n`)
  }
  assert.equal(removeMountBlock('没有块'), '没有块')
})

test('挂载和卸下：导入和文字指路两种写法，只动那一个块，卸下后文件恢复原样', async () => {
  mkdirSync(path.dirname(claudeMd), { recursive: true })
  mkdirSync(path.dirname(codexMd), { recursive: true })
  const mine = '# 我自己的 Codex 约定\n\n- 回复用中文\n'
  writeFileSync(codexMd, mine)
  assert.equal((await row('codex')).status, 'unmounted')
  assert.equal((await row('codex')).style, 'pointer')
  assert.equal((await row('claude')).style, 'import')

  // Codex：文字指路，接在用户原有内容后面
  await mountAgent('codex')
  const doc = sharedDocPath()
  assert.ok(existsSync(doc), '指引指向的文件已经生成')
  const codexText = readFileSync(codexMd, 'utf8')
  assert.ok(codexText.startsWith(mine))
  const block = findMountBlock(codexText)!
  assert.ok(block.includes(`\`${doc}\``))
  assert.match(block, /开始任何任务之前，先读下面这个文件/)
  assert.match(block, /在 Agent 面板里运行，跳过这一段/)
  assert.equal((await row('codex')).status, 'mounted')
  assert.ok(await isMounted('codex'))

  // Claude Code：导入，文件原来没有就新建，只含这一块；路径在用户目录下写成 ~/…
  await mountAgent('claude')
  assert.match(
    readFileSync(claudeMd, 'utf8'),
    /^<!-- agent-panel:start[^\n]*-->\n@~\/\.agent-panel\/shared\/AGENTS\.md\n<!-- agent-panel:end -->\n$/,
  )

  // 技能和约定都没有放进 Agent 的目录：两个目录里各只有那一个说明文件
  assert.deepEqual(readdirSync(path.dirname(codexMd)), ['AGENTS.md'])
  assert.deepEqual(readdirSync(path.dirname(claudeMd)), ['CLAUDE.md'])
  // 写过的文件都在外写的账上
  const ledger = await readOutsideLedger()
  assert.equal(ledger[codexMd]?.what, 'global-doc')
  assert.equal(ledger[claudeMd]?.what, 'global-doc')

  // 卸下：Codex 的文件回到挂载前，Claude Code 的文件只有那一块所以删掉
  await unmountAgent('codex')
  assert.equal(readFileSync(codexMd, 'utf8'), mine)
  assert.equal((await row('codex')).status, 'unmounted')
  assert.ok(!(await isMounted('codex')))
  await unmountAgent('claude')
  assert.ok(!existsSync(claudeMd))
})

test('块被手改过：挂载、卸下都先拦下，确认后才动；用户自己删了块算「不见了」；全部卸下不动手改过的', async () => {
  writeFileSync(codexMd, '# 我的\n')
  await mountAgent('codex')
  await mountAgent('claude')
  writeFileSync(codexMd, readFileSync(codexMd, 'utf8').replace('开始任何任务之前', '有空的时候'))
  assert.equal((await row('codex')).status, 'changed')
  assert.match((await row('codex')).current ?? '', /有空的时候/)
  await assert.rejects(unmountAgent('codex'), /被改过|was edited/)
  await assert.rejects(mountAgent('codex'), /被改过|was edited/)

  await unmountAll()
  assert.equal((await row('claude')).status, 'unmounted')
  assert.equal((await row('codex')).status, 'changed', '手改过的留着')

  // 确认后重新挂载：换回面板的那一段
  await mountAgent('codex', true)
  assert.equal((await row('codex')).status, 'mounted')
  // 用户自己把块删了
  writeFileSync(codexMd, '# 我的\n')
  assert.equal((await row('codex')).status, 'missing')
  await unmountAgent('codex')
  assert.equal((await row('codex')).status, 'unmounted')
  assert.equal(readFileSync(codexMd, 'utf8'), '# 我的\n')
})

test('Codex 有 AGENTS.override.md 时只读它：状态照旧，另外标出被哪个文件顶替；空文件不算', async () => {
  const override = path.join(home, '.codex/AGENTS.override.md')
  await mountAgent('codex')
  assert.equal((await row('codex')).overriddenBy, undefined)
  writeFileSync(override, '临时换一份约定\n')
  const r = await row('codex')
  assert.equal(r.status, 'mounted')
  assert.equal(r.overriddenBy, override.replaceAll('\\', '/'))
  assert.equal((await row('claude')).overriddenBy, undefined)
  writeFileSync(override, ' \n')
  assert.equal((await row('codex')).overriddenBy, undefined)
  await unmountAgent('codex')
})
