/**
 * 共用文档根的模块文档删除守卫（用户 2026-12-02）：认得出的删除写法拦下，别处的删除和改文件不拦。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { sharedDocDeleteDeny, sharedDocDeletes } from './guards-docs.ts'

const root = path.resolve('/w/ProjectDoc/docs')
const cwd = path.resolve('/w/Main/Game')
const docs = { root, branch: 'Main' }
const shell = (command: string): HookFacts =>
  ({ event: 'tool.before', tool: { kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] } }) as never
const edit = (input: Record<string, unknown>): HookFacts =>
  ({ event: 'tool.before', tool: { kind: 'edit', name: 'apply_patch', input, path: '', paths: [] } }) as never
const mod = (name: string) => path.join(root, 'modules', name).replace(/\\/g, '/')

test('删共用文档根 modules/ 下的东西：rm、Remove-Item、git rm、脚本、补丁都认', () => {
  assert.deepEqual(sharedDocDeletes(docs, cwd, shell(`rm -rf "${mod('combat')}"`)), ['modules/combat'])
  assert.deepEqual(sharedDocDeletes(docs, cwd, shell(`cd x && Remove-Item -Recurse ${mod('ui')}/*`)), ['modules/ui'])
  assert.deepEqual(sharedDocDeletes(docs, root, shell('git -C . rm -r modules/net')), ['modules/net'])
  assert.deepEqual(
    sharedDocDeletes(docs, cwd, shell(`cd ${root} && rm -rf modules/net`)),
    ['modules/net'],
    '先换了目录',
  )
  assert.deepEqual(sharedDocDeletes(docs, cwd, shell(`for f in a; do rmdir /s /q "${mod('ui')}"; done`)), [
    'modules/ui',
  ])
  assert.deepEqual(sharedDocDeletes(docs, cwd, shell(`python -c "import shutil; shutil.rmtree('${mod('a')}')"`)), [
    'modules/a',
  ])
  assert.deepEqual(
    sharedDocDeletes(
      docs,
      cwd,
      edit({ input: `*** Begin Patch\n*** Delete File: ${mod('b')}/README.md\n*** End Patch` }),
    ),
    ['modules/b/README.md'],
  )
  const deny = sharedDocDeleteDeny(docs, cwd, shell(`rm -rf ${mod('combat')}`))
  assert.match(deny, /各分支共用文档根里的模块文档（当前分支「Main」）/)
  assert.match(deny, /gate 填 "shared-doc-guard"/)
})

test('不拦：别处的删除、只读命令、不是共用文档根', () => {
  assert.equal(sharedDocDeleteDeny(docs, cwd, shell('rm -rf Source/Old')), '')
  assert.equal(sharedDocDeleteDeny(docs, cwd, shell(`cat > a.md <<'EOF'\nrm -rf ${mod('combat')}\nEOF`)), '')
  assert.equal(sharedDocDeleteDeny(docs, cwd, shell(`rm -rf ${root}/adr/0001.md`)), '')
  assert.equal(sharedDocDeleteDeny(docs, cwd, shell(`cat ${mod('combat')}/README.md`)), '')
  assert.equal(sharedDocDeleteDeny(undefined, cwd, shell(`rm -rf ${mod('combat')}`)), '')
})
