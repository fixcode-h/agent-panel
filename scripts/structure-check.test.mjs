// scripts/structure-check.mjs 的「整份写回对话记录」（taskWrites）：在临时仓库里造几个文件，看拦不拦
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkStructure, measure } from './structure-check.mjs'

/** 造一个只有这几个文件的仓库；taskWrites 是基线里记着的数 */
function repo(t, files, taskWrites = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'structure-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd: root })
  const caps = {
    functions: {},
    flatFiles: { server: [], shared: [], 'web/src/lib': [] },
    taskFields: 0,
    preprocess: 0,
    orchInlineTools: 0,
    hostMembers: {},
    taskWrites,
  }
  for (const [f, text] of Object.entries({ ...files, 'scripts/structure-caps.json': JSON.stringify(caps) })) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    writeFileSync(path.join(root, f), text)
  }
  return root
}

const WRITE = 'export const save = (s, tk) => s.store.update(tk.id, tk)\n'

test('新文件里整份写回对话记录：拦下，报错里写清改用什么', (t) => {
  const errors = checkStructure(repo(t, { 'server/tasks/fresh.ts': WRITE }))
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^server\/tasks\/fresh\.ts：.* 1 处（基线 0）/)
  assert.match(errors[0], /store\.edit\(id, \(task\) => \(\{/)
})

test('已有的文件：不超过基线照旧放行，多一处就拦（换行写的也数）', (t) => {
  const caps = { 'server/tasks/old.ts': 1 }
  assert.deepEqual(checkStructure(repo(t, { 'server/tasks/old.ts': WRITE }, caps)), [])
  const wrapped = `${WRITE}export const again = (s, tk) =>\n  s.store\n    .update(tk.id, tk)\n`
  assert.match(checkStructure(repo(t, { 'server/tasks/old.ts': wrapped }, caps))[0], /2 处（基线 1）/)
})

test('只提交改动的、别的存储、注释和测试里写到的都不算', (t) => {
  const root = repo(t, {
    'server/tasks/good.ts':
      "export const f = (s, id) => s.store.edit(id, () => ({ title: 'x' })) // 不用 store.update(id, tk)\n",
    'server/schedules/jobs.ts': WRITE,
    'server/mcp.ts': 'export const g = (d, x) => d.mcpStore.update(x.id, x)\n',
    'server/tasks/good.test.ts': WRITE,
  })
  assert.deepEqual(measure(root).taskWrites, {})
})
