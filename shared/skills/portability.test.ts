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
import { isPanelPart, withPanelPart, withoutPanelPart } from './panel-part.ts'
import { installDirOf, readDirsOf, skillDirReaders } from './agent-dirs.ts'
import { CLIS } from '../clis.ts'

const doc = (fm: string, body = '正文') => `---\nname: x\ndescription: y\n${fm}---\n\n${body}\n`

test('声明：metadata.agent-panel 和 agent-panel-tools', () => {
  const t = doc(
    'compatibility: 要接上 UE 插件的工具\nmetadata:\n  agent-panel: needs-tools\n  agent-panel-tools: ue_lua, ue_gm\n',
  )
  assert.deepEqual(declaredPortability(t), { level: 'needs-tools', tools: ['ue_gm', 'ue_lua'] })
  // 旧包里的旧写法 panel-only 按 needs-tools 算
  assert.equal(declaredPortability(doc('metadata:\n  agent-panel: panel-only\n'))?.level, 'needs-tools')
  assert.equal(declaredPortability(doc('metadata:\n  agent-panel: nope\n')), null)
  assert.equal(declaredPortability(doc('')), null)
})

test('推断：插件工具是 needs-tools，面板工具是 enhanced，都没有是 standalone', () => {
  assert.equal(inferPortability(doc('', '调 `ue_gametest action=run`')).level, 'needs-tools')
  assert.equal(inferPortability(doc('', '最后调 submit_diagnosis 交报告')).level, 'enhanced')
  assert.equal(inferPortability(doc('', '写清楚函数职责')).level, 'standalone')
  // 单个词的工具名只认面板的写法：命令行的 find、普通英文不算
  assert.deepEqual(scanPanelTools(doc('', '找代码用面板的 `find`，或 find action=symbol')).panel, ['find'])
  assert.deepEqual(
    scanPanelTools(doc('', '`find . -maxdepth 3`；`find` 一定带 -maxdepth；events.find((e) => e)')).panel,
    [],
  )
  // 技能自带的脚本文件名不是工具
  assert.deepEqual(scanPanelTools(doc('', '跑 `python ue_preview.py`，再调 `ue_lua`')).plugin, ['ue_lua'])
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

/** 技能目录里的全部文件（相对路径，/ 分隔） */
function filesOf(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? filesOf(dir, `${rel}${d.name}/`) : [`${rel}${d.name}`],
  )
}

test('每个自带技能都写了关联度；通用正文里不出现面板工具，面板内容只在 panel.md 和 panel/（ADR 0107）', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../skills')
  for (const cat of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const s of readdirSync(path.join(root, cat.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const dir = path.join(root, cat.name, s.name)
      const d = declaredPortability(readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))
      assert.ok(d, `${s.name} 没写 metadata.agent-panel（standalone / needs-tools）`)
      assert.notEqual(d.level, 'enhanced', `${s.name}：自带技能不用 enhanced，面板内容搬进 panel.md 后标 standalone`)
      for (const rel of filesOf(dir).filter((f) => f.endsWith('.md') && !isPanelPart(f))) {
        const hit = scanPanelTools(readFileSync(path.join(dir, rel), 'utf8'))
        assert.deepEqual(hit.panel, [], `${s.name}/${rel} 里写了面板工具 ${hit.panel.join('、')}：搬进 panel.md`)
        if (d.level === 'standalone')
          assert.deepEqual(hit.plugin, [], `${s.name}/${rel} 标成 standalone，却写了插件工具 ${hit.plugin.join('、')}`)
      }
    }
  }
})

test('面板补充：接在 frontmatter 后面、正文前面；装出去的那份不带', () => {
  const t = doc('metadata:\n  agent-panel: standalone\n', '# 标题\n\n通用做法')
  const out = withPanelPart(t, '- 结论用 submit_verdict 交\n')
  assert.ok(out.startsWith(t.slice(0, t.indexOf('---\n\n') + 4)), 'frontmatter 原样')
  assert.ok(out.indexOf('## 在 Agent 面板里') < out.indexOf('# 标题'))
  assert.ok(out.indexOf('submit_verdict') < out.indexOf('通用做法'))
  assert.equal(withPanelPart(t, undefined), t)
  assert.equal(withPanelPart(t, '  \n'), t)
  assert.deepEqual(
    [
      ...withoutPanelPart(
        new Map([
          ['SKILL.md', 1],
          ['panel.md', 2],
          ['panel/full-flow.md', 3],
          ['a/panel.md', 4],
        ]),
      ).keys(),
    ],
    ['SKILL.md', 'a/panel.md'],
  )
})

test('Agent 技能目录注册表：安装目录、共读目录', () => {
  const codex = CLIS.find((d) => d.id === 'codex')!
  assert.equal(installDirOf(codex), '~/.agents/skills')
  assert.ok(readDirsOf(codex).includes('~/.agents/skills'))
  const readers = skillDirReaders(CLIS, '~/.agents/skills')
  for (const id of ['codex', 'pi', 'commandcode']) assert.ok(readers.includes(id), `${id} 也读 ~/.agents/skills`)
  assert.equal(installDirOf(CLIS.find((d) => d.id === 'claude')!), '~/.claude/skills')
})
