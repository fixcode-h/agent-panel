/**
 * 把 UEToVS 这类独立工具接到 Codex / Claude Code 的全局配置上再取消（ADR 0115）：写的和它自己的安装器一字不差，
 * 取消后每个字节都和接上之前一样，用户自己配的同名条目不碰。用临时目录当用户目录
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, test } from 'node:test'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-exact-entry-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete process.env[k]

const { getCli } = await import('../../shared/clis.ts')
const { setLang } = await import('../../shared/i18n.ts')
const { dropExactEntry, exactEntryMatch, putExactEntry } = await import('./exact-entry.ts')
setLang('zh')

const codex = getCli('codex')!
const claude = getCli('claude')!
const toml = path.join(home, '.codex/config.toml')
const json = path.join(home, '.claude.json')
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const get = (file: string) => readFileSync(file, 'utf8')

const CMD = 'C:\\Users\\me\\AppData\\Local\\UEToVS\\Mcp\\uetovs-mcp.cmd'
const UETOVS = { name: 'uetovs', command: CMD, args: [], fields: { env_vars: ['AGENT_PANEL_RUN'] } }
const TABLE = `[mcp_servers.uetovs]
command = ${JSON.stringify(CMD)}
args = []
env_vars = ["AGENT_PANEL_RUN"]
`
const OWN = 'model = "gpt-6.3-astra"\n\n\n\n[projects."/w"]\ntrust_level = "trusted"\n'

beforeEach(() => {
  rmSync(path.dirname(toml), { recursive: true, force: true })
  rmSync(json, { force: true })
})

test('Codex：写的和安装器一字不差，取消后逐字还原；没有这个文件的删掉，用户的空文件留着', async () => {
  for (const was of [undefined, '', OWN, OWN.trimEnd(), OWN.replaceAll('\n', '\r\n')]) {
    if (was === undefined) rmSync(path.dirname(toml), { recursive: true, force: true })
    else put(toml, was)
    await putExactEntry(codex, UETOVS)
    const on = get(toml)
    assert.ok(on.startsWith(was ?? ''))
    assert.equal(
      on
        .slice((was ?? '').length)
        .replaceAll('\r\n', '\n')
        .trim(),
      TABLE.trim(),
    )
    assert.equal(await exactEntryMatch(codex, UETOVS), 'same')
    await putExactEntry(codex, UETOVS)
    assert.equal(get(toml), on, '再接一次什么都不变')
    await dropExactEntry(codex, UETOVS)
    assert.equal(existsSync(toml) ? get(toml) : undefined, was)
  }
  // 没接着时取消：不动文件，也不新建
  await dropExactEntry(codex, UETOVS)
})

test('Codex：用户给它设过放行的先问；同名的是别的东西时不覆盖也不删；读不通不写', async () => {
  await putExactEntry(codex, UETOVS)
  const more = `${get(toml)}\n[mcp_servers.uetovs.tools.search_symbols]\napproval_mode = "approve"\n\n[tui]\ntheme = "x"\n`
  put(toml, more)
  assert.equal(await exactEntryMatch(codex, UETOVS), 'more')
  await assert.rejects(dropExactEntry(codex, UETOVS), /多了几项/)
  assert.equal(get(toml), more)
  await dropExactEntry(codex, UETOVS, { force: true })
  assert.equal(get(toml).trim(), '[tui]\ntheme = "x"')

  const other = '[mcp_servers.uetovs]\ncommand = "D:/my/uetovs.exe"\n'
  put(toml, other)
  assert.equal(await exactEntryMatch(codex, UETOVS), 'other')
  await assert.rejects(putExactEntry(codex, UETOVS), /已经有一个「uetovs」/)
  await assert.rejects(dropExactEntry(codex, UETOVS, { force: true }), /手动删/)
  assert.equal(get(toml), other)

  put(toml, 'a = \n')
  await assert.rejects(putExactEntry(codex, UETOVS), /读不通/)
  assert.equal(get(toml), 'a = \n')
})

test('Claude Code：只动 mcpServers 里这一个键，别的键和排版不变', async () => {
  const was = '{\n  "numStartups": 3,\n  "mcpServers": {\n    "mine": {"command": "x"}\n  }\n}'
  const entry = { name: 'emmylua', url: 'http://127.0.0.1:9330/mcp' }
  put(json, was)
  await putExactEntry(claude, entry)
  assert.deepEqual(JSON.parse(get(json)).mcpServers.emmylua, { type: 'http', url: entry.url })
  await dropExactEntry(claude, entry)
  assert.equal(get(json), was)
})
