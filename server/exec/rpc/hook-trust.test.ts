import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// store.ts 在模块顶层就算数据目录：import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'hook-trust-'))
const { getCli } = await import('../../../shared/clis.ts')
const { HOOK_SCRIPT_ENV } = await import('../../../shared/hooks/index.ts')
const { hookTrustArgs, panelHooks, trustArgs } = await import('./hook-trust.ts')
const { CACHE_DIR } = await import('../../store.ts')

const codex = getCli('codex')!
const FAKE = path.resolve('scripts/fake-cli/fake-cli.mjs')
const hook = (event: string) => `hooks.${event}=[{hooks=[{type='command',command='node "$${HOOK_SCRIPT_ENV}" x'}]}]`

test('只认面板自己的钩子：来自启动参数、命令引用了转发脚本；用户自己配的不碰', () => {
  const list = {
    result: {
      data: [
        {
          hooks: [
            {
              key: 'a',
              source: 'sessionFlags',
              currentHash: 'h1',
              command: `node "$${HOOK_SCRIPT_ENV}"`,
              trustStatus: 'untrusted',
            },
            {
              key: 'b',
              source: 'user',
              currentHash: 'h2',
              command: `node "$${HOOK_SCRIPT_ENV}"`,
              trustStatus: 'untrusted',
            },
            { key: 'c', source: 'sessionFlags', currentHash: 'h3', command: 'echo mine', trustStatus: 'trusted' },
          ],
        },
      ],
    },
  }
  assert.deepEqual(panelHooks(list), [{ key: 'a', hash: 'h1', trusted: false }])
  assert.deepEqual(panelHooks({ error: { message: 'x' } }), [])
})

test('信任拼成一条 -c hooks.state（Codex 0.178 实测的写法），键里的引号和点不会弄坏参数', () => {
  assert.deepEqual(trustArgs(codex, [{ key: '/<session-flags>/config.toml:stop:0:0', hash: 'sha256:ab' }]), [
    '-c',
    'hooks.state={"/<session-flags>/config.toml:stop:0:0"={trusted_hash="sha256:ab"}}',
  ])
  assert.deepEqual(trustArgs(codex, []), [])
})

test('第一次起进程问出哈希并确认 CLI 认，之后直接用缓存；不往 CLI 的目录写', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'hook-trust-home-'))
  const log = path.join(home, 'fake.log')
  const o = {
    command: process.execPath,
    args: [FAKE, 'app-server', '-c', hook('Stop')],
    cwd: home,
    env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), FAKE_CLI_LOG: log },
    version: '0.178.0',
  }
  const want = ['-c', 'hooks.state={"/<session-flags>/config.toml:stop:0:0"={trusted_hash="sha256:fake-Stop"}}']
  assert.deepEqual(await hookTrustArgs(codex, o), want)
  const saved = JSON.parse(readFileSync(path.join(CACHE_DIR, 'hook-trust.json'), 'utf8'))
  assert.equal(Object.values<{ ok: boolean }>(saved)[0].ok, true)
  // 第二次：命令指向不存在的程序也照样给得出来，说明没有再起进程
  assert.deepEqual(await hookTrustArgs(codex, { ...o, command: process.execPath }), want)
  assert.ok(!existsSync(`${log}.trust`), '没有用 config/batchWrite 写配置')
  assert.ok(!existsSync(path.join(home, '.codex')), '没碰 Codex 的目录')
  // 没装面板钩子的一轮不带、也不问
  assert.deepEqual(await hookTrustArgs(codex, { ...o, args: [FAKE, 'app-server'] }), [])
})
