import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AppProxyOverview, ProgramState } from '@shared/tools/app-proxy/schema'
import { programBreaks } from './alerts'

const NOW = 1_000_000_000
const view = (states: Record<string, ProgramState>, since = 0) =>
  ({
    config: { programs: Object.keys(states).map((id) => ({ id, name: id })) },
    programs: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [id, { state, since: NOW - since, proxy: '', why: '节点断了' }]),
    ),
  }) as unknown as Pick<AppProxyOverview, 'config' | 'programs'>
const names = (r: ReturnType<typeof programBreaks>) => r.down.map((x) => x.name)

test('走不了代理的提醒：刚断的报一次，自己关的不报，都恢复了收掉提示', () => {
  const a = programBreaks(undefined, view({ codex: 'on', claude: 'checking' }), NOW)
  assert.deepEqual([names(a), a.back], [[], true])
  const b = programBreaks(a.states, view({ codex: 'down', claude: 'off' }), NOW)
  assert.deepEqual([names(b), b.back], [['codex'], false])
  // 还断着、断的地方变了：不重复报
  assert.deepEqual(names(programBreaks(b.states, view({ codex: 'core', claude: 'on' }), NOW)), [])
  assert.equal(programBreaks(b.states, view({ codex: 'on', claude: 'on' }), NOW).back, true)
})

test('走不了代理的提醒：打开面板时早就断着的不补报，刚断的才报', () => {
  assert.deepEqual(names(programBreaks(undefined, view({ codex: 'down' }, 10 * 60_000), NOW)), [])
  assert.deepEqual(names(programBreaks(undefined, view({ codex: 'down' }, 5_000), NOW)), ['codex'])
})
