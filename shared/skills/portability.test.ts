/**
 * 技能和面板的关联度（ADR 0100）：声明的读法、按正文推断、「面板增强」副本加说明；
 * 以及仓库里每个自带技能都写了声明、写的级别不比正文用到的工具低（离开面板会调不存在的工具却标成「也能用」）。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { declaredPortability, inferPortability, scanPanelTools, withOutsideNote } from './portability.ts'
import { installDirOf, readDirsOf, skillDirReaders } from './agent-dirs.ts'
import { CLIS } from '../clis.ts'

const doc = (fm: string, body = '正文') => `---\nname: x\ndescription: y\n${fm}---\n\n${body}\n`

test('声明：metadata.agent-panel 和 agent-panel-tools', () => {
  const t = doc(
    'compatibility: 只能在面板用\nmetadata:\n  agent-panel: panel-only\n  agent-panel-tools: ue_lua, ue_gm\n',
  )
  assert.deepEqual(declaredPortability(t), { level: 'panel-only', tools: ['ue_gm', 'ue_lua'] })
  assert.equal(declaredPortability(doc('metadata:\n  agent-panel: nope\n')), null)
  assert.equal(declaredPortability(doc('')), null)
})

test('推断：插件工具是 panel-only，面板工具是 enhanced，都没有是 standalone', () => {
  assert.equal(inferPortability(doc('', '调 `ue_gametest action=run`')).level, 'panel-only')
  assert.equal(inferPortability(doc('', '最后调 submit_diagnosis 交报告')).level, 'enhanced')
  assert.equal(inferPortability(doc('', '写清楚函数职责')).level, 'standalone')
  // frontmatter 里提到的不算（声明本身会写工具名）
  assert.deepEqual(scanPanelTools(doc('metadata:\n  agent-panel-tools: ue_lua\n')).plugin, [])
})

test('面板增强的副本：说明插在 frontmatter 后面，frontmatter 原样', () => {
  const t = doc('metadata:\n  agent-panel: enhanced\n', '# 标题')
  const out = withOutsideNote(t, ['set_plan'])
  assert.ok(out.startsWith(t.slice(0, t.indexOf('---\n\n') + 4)))
  assert.match(out, /不在 Agent 面板里运行时.*`set_plan`/)
  assert.ok(out.trimEnd().endsWith('# 标题'))
  assert.match(withOutsideNote('# 没有 frontmatter', []), /^> \*\*不在 Agent 面板里运行时/)
})

test('每个自带技能都写了关联度，且不低于正文实际用到的工具', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../skills')
  const order = { standalone: 0, enhanced: 1, 'panel-only': 2 }
  for (const cat of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const s of readdirSync(path.join(root, cat.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const text = readFileSync(path.join(root, cat.name, s.name, 'SKILL.md'), 'utf8')
      const d = declaredPortability(text)
      assert.ok(d, `${s.name} 没写 metadata.agent-panel（standalone / enhanced / panel-only）`)
      const inferred = inferPortability(text).level
      // 用了插件工具的标 enhanced 也行（偶尔提一句，主体不靠它）；只是不能标成「离开面板也能用」
      const min = inferred === 'panel-only' ? 1 : order[inferred]
      assert.ok(order[d.level] >= min, `${s.name} 标成 ${d.level}，但正文用了面板工具（推断 ${inferred}）`)
    }
  }
})

test('Agent 技能目录注册表：安装目录、共读目录', () => {
  const codex = CLIS.find((d) => d.id === 'codex')!
  assert.equal(installDirOf(codex), '~/.agents/skills')
  assert.ok(readDirsOf(codex).includes('~/.agents/skills'))
  const readers = skillDirReaders(CLIS, '~/.agents/skills')
  for (const id of ['codex', 'pi', 'commandcode']) assert.ok(readers.includes(id), `${id} 也读 ~/.agents/skills`)
  assert.equal(installDirOf(CLIS.find((d) => d.id === 'claude')!), '~/.claude/skills')
})
