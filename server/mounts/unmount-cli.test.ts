/**
 * 不依赖面板的清理脚本（scripts/unmount-agents.mjs，ADR 0113）：照账撤、没有账本时按标记找，都要逐字还原；
 * 用户改过的不动。真的起一个 node 跑，用户目录是临时的
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { McpServer } from '../../shared/library.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-unmount-'))
const data = path.join(home, 'data')
process.env.AGENT_PANEL_DATA = data
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { getCli } = await import('../../shared/clis.ts')
const { mountBlock } = await import('../../shared/mounts/block.ts')
const { applyWrites } = await import('./pointers/index.ts')
const { writeLedger } = await import('./ledger.ts')
const { unmountScriptText } = await import('../../scripts/gen-unmount.mjs' as string)

const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/unmount-agents.mjs')
const run = (args: string[], script = SCRIPT) => {
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, LANG: 'zh_CN.UTF-8' }
  const r = spawnSync(process.execPath, [script, ...args], { cwd: home, env, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const at = (f: string) => path.join(home, f)
const get = (f: string) => readFileSync(at(f), 'utf8')
const FILES: Record<string, string> = {
  '.claude/settings.json': '{\r\n    "model": "opus",\r\n    "permissions": { "allow": ["A"] }\r\n}',
  '.codex/config.toml': 'model = "gpt-5"\n\n[projects."/w"]\ntrust_level = "trusted"',
  '.codex/AGENTS.md': '# 我的约定\n',
}
/** 数据目录以外的全部文件 */
const snap = () =>
  Object.fromEntries(
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => path.relative(home, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
      .filter((f) => !f.startsWith('data/'))
      .map((f) => [f, lstatSync(at(f)).isSymbolicLink() ? '->' : get(f)]),
  )

const GPT: McpServer = {
  name: 'gptimage',
  transport: 'stdio',
  command: 'node',
  args: ['x.mjs'],
  env: { AGENT_PANEL_PLUGIN_ENTRY: 'gpt-image' },
  url: '',
  headers: {},
}

/** 三个 Agent 都挂上，账本写好 */
async function mountAll() {
  for (const e of readdirSync(home)) rmSync(at(e), { recursive: true, force: true })
  for (const [f, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(at(f)), { recursive: true })
    writeFileSync(at(f), text)
  }
  const agents: Record<string, AgentMount> = {}
  for (const cli of ['claude', 'codex', 'pi']) {
    const def = getCli(cli)!
    const dir = `${data.replaceAll('\\', '/')}/mount/${cli}`
    mkdirSync(`${dir}/skills/a`, { recursive: true })
    writeFileSync(`${dir}/skills/a/SKILL.md`, 'x')
    const block = mountBlock({ docPath: `${dir}/AGENTS.md`, importSyntax: def.globalDocImport })
    const servers = def.mount ? [GPT] : []
    const res = await applyWrites({ def, dir, block, skills: ['a'], servers, guards: true }, undefined, false)
    agents[cli] = { via: def.mount ? 'native' : 'doc', at: '', clients: {}, ...res }
  }
  await writeLedger({ version: 2, agents })
  // 用户在 Codex 里点过信任：它把记录写在配置最后
  const conf = '.codex/config.toml'
  const keys = ['pre_tool_use', 'post_tool_use', 'stop'].map((k) => `${at(conf).replaceAll('\\', '\\\\')}:${k}:0:0`)
  const state = keys.map((k) => `\n[hooks.state."${k}"]\ntrusted_hash = "sha256:x"\n`).join('')
  writeFileSync(at(conf), `${get(conf)}\n[hooks.state]\n${state}`)
  for (const f of ACCESS) {
    mkdirSync(path.dirname(path.join(data, 'mount', f)), { recursive: true })
    writeFileSync(path.join(data, 'mount', f), '{}')
  }
}
/** 连面板用的：凭据、上次的工具清单、面板在哪个端口 */
const ACCESS = ['keys/claude.json', 'keys/codex.json', 'tools/codex/base.json', 'entry.json']
const access = () => ACCESS.filter((f) => existsSync(path.join(data, 'mount', f)))

test('仓库里的脚本是最新的：改了 server/mounts/unmount-cli.ts、edit/ 或 CLI 定义要跑 npm run gen:unmount', async () => {
  assert.equal(readFileSync(SCRIPT, 'utf8'), await unmountScriptText())
})

test('照账本全部撤掉，逐字还原；放在挂载目录里直接跑也找得到数据目录；先看一遍不动文件', async () => {
  await mountAll()
  const mounted = snap()
  const script = path.join(data, 'mount/unmount.mjs')
  copyFileSync(SCRIPT, script)
  const dry = run(['--dry-run'], script)
  assert.equal(dry.code, 0, dry.out)
  assert.match(dry.out, /会撤掉 11 处/)
  assert.deepEqual([snap(), access()], [mounted, ACCESS])
  const r = run([], script)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /撤掉了 11 处/)
  assert.deepEqual([snap(), access()], [FILES, []], '凭据跟着作废')
  assert.ok(!existsSync(at('.pi')) && !existsSync(at('.agents')), '面板新建的目录也不留')
  assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'config/agent-mounts.json'), 'utf8')).agents, {})
  assert.match(run([], script).out, /没有面板写的内容/)
})

test('面板的数据目录整个没了：按标记和固定名字找出来撤；只剩空壳的上级一起收拾', async () => {
  await mountAll()
  rmSync(data, { recursive: true })
  const r = run([])
  assert.equal(r.code, 0, r.out)
  const left = snap()
  // 没有账就不知道哪些文件是面板新建的（撤空了的留一个空文件）、原来有没有结尾换行（按有算）；别的逐字相同
  assert.deepEqual(left, {
    ...FILES,
    '.codex/config.toml': `${FILES['.codex/config.toml']}\n`,
    '.claude/CLAUDE.md': '',
    '.pi/agent/AGENTS.md': '',
  })
})

test('用户改过的、读不通的不动，退出码说明还有剩的；--force 一起撤；--agent 只撤一个', async () => {
  await mountAll()
  writeFileSync(at('.codex/AGENTS.md'), get('.codex/AGENTS.md').replace('开始任何任务', '我改过：开始任何任务'))
  writeFileSync(at('.codex/config.toml'), get('.codex/config.toml').replace('"x.mjs"', '"y.mjs"'))
  const one = run(['--data', data, '--agent', 'claude'])
  assert.equal(one.code, 0, one.out)
  assert.ok(!existsSync(at('.claude/CLAUDE.md')) && get('.codex/config.toml').includes('gptimage'))
  const r = run(['--data', data])
  assert.equal(r.code, 2, r.out)
  assert.match(r.out, /还有 2 处没动/)
  assert.match(get('.codex/AGENTS.md'), /我改过/)
  assert.deepEqual(access(), ['keys/codex.json', 'tools/codex/base.json', 'entry.json'], '配置里还留着的要用')
  assert.doesNotMatch(get('.codex/config.toml'), /hooks/, '没改过的钩子照撤，信任一起')
  writeFileSync(at('.codex/config.toml'), get('.codex/config.toml').replace('"y.mjs"', '"x.mjs"'))
  const f = run(['--data', data, '--force'])
  assert.equal(f.code, 0, f.out)
  assert.deepEqual(snap(), FILES)
  assert.equal(run(['--what']).code, 1)
})

test('账本在、但不含现在这几处（换过数据目录、账本被清空）：不能说「没有面板写的内容」，--force 照标记撤', async () => {
  await mountAll()
  await writeLedger({ version: 2, agents: {} })
  const r = run(['--data', data])
  assert.equal(r.code, 2, r.out)
  assert.match(r.out, /--force/)
  assert.match(get('.codex/config.toml'), /gptimage/)
  assert.equal(run(['--data', data, '--force']).code, 0)
  assert.doesNotMatch(JSON.stringify(snap()), /agent-panel/)
})
