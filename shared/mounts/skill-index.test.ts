/** 写进全局说明的技能短索引（ADR 0113）：每轮都带，总长要管住；技能再多也不能把用户的全局说明撑爆 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { SKILL_INDEX_MAX, skillIndexLines } from './skill-index.ts'

const many = (n: number, when: string) => Array.from({ length: n }, (_, i) => ({ name: `skill-${i}`, when }))
const size = (lines: string[]) => lines.join('\n').length

test('短索引：放得下照原话写；放不下先逐档截短、断在标点上；还放不下只留前面的并说还有几个', () => {
  assert.deepEqual(
    skillIndexLines(
      [
        { name: 'a', when: '写 Lua\n  代码时。' },
        { name: 'b', when: '' },
      ],
      '${name}',
    ),
    ['- `$a`：写 Lua 代码时', '- `$b`'],
  )
  const when =
    '写或改代码时：格式和注释的写法，系统怎么拆成门面和职责文件，状态枚举和转移表放在哪，定时器用项目共用的，日志也用共用的'
  const short = skillIndexLines(many(20, when), '${name}')
  assert.equal(short.length, 20)
  assert.ok(size(short) <= SKILL_INDEX_MAX)
  assert.ok(short.every((l) => l.startsWith('- `$skill-') && when.startsWith(l.split('`：')[1]!.replace(/…$/, ''))))
  const cut = skillIndexLines(many(200, when), '${name}')
  assert.ok(size(cut) <= SKILL_INDEX_MAX)
  assert.equal(cut.at(-1), `- 另外 ${200 - (cut.length - 1)} 个看技能清单`)
})
