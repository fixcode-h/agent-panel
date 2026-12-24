/** 项目 AGENTS.md 里的那一段指路：没有账本，撤掉后仍要和写之前逐字相同；别人的字一个不动 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cutGuide, guideState, guideText, hasConflict, importsDoc, putGuide } from './guide-block.ts'

const BODY = guideText({ ue: true, lua: true, p4: true })

test('写上再撤掉逐字还原：有没有结尾换行、CRLF、空文件、新建的都一样；改旧的只换那一段', () => {
  for (const was of [
    undefined,
    '',
    '# 项目\n',
    '# 项目',
    '# 项目\r\n\r\n约定\r\n',
    '# 项目\r\n约定',
    '\ufeff# 项目\n\n\n',
  ]) {
    const on = putGuide(was, BODY)!
    assert.equal(guideState(on, BODY), 'ours', JSON.stringify(was))
    if (was?.includes('\r\n')) assert.ok(!/[^\r]\n/.test(on), '跟着文件用 CRLF')
    assert.equal(putGuide(on, BODY), on, '再写一次什么都不变')
    assert.equal(cutGuide(on)!.text, was)
    // 过时的换成新的，再撤也还原
    const old = putGuide(was, '旧的一段')!
    assert.equal(guideState(old, BODY), 'changed')
    assert.equal(cutGuide(putGuide(old, BODY)!)!.text, was)
  }
  // 用户后来在下面接着写的留着
  assert.equal(cutGuide(`${putGuide('# 项目\n', BODY)}\n## 后加的\n`)!.text, '# 项目\n\n## 后加的\n')
})

test('标记坏了不敢动；内容不超过 15 行、不带本机路径；没什么可指的为空', () => {
  const on = putGuide('# 项目\n', BODY)!
  for (const bad of [on.replace('<!-- agent-panel:tools:end -->', ''), on + on]) {
    assert.equal(guideState(bad, BODY), 'broken')
    assert.equal(putGuide(bad, BODY), undefined)
    assert.equal(cutGuide(bad), undefined)
  }
  assert.ok(putGuide(undefined, BODY)!.trimEnd().split('\n').length <= 15)
  assert.doesNotMatch(BODY, /[A-Za-z]:[\\/]|\/home\/|\/Users\/|%\w+%|~\//)
  assert.equal(guideText({ ue: false, lua: false, p4: false }), '')
  assert.ok(hasConflict('<<<<<<< HEAD\na\n=======\nb\n>>>>>>> dev\n'))
  assert.ok(!hasConflict('标题\n=======\n'))
})

test('CLAUDE.md 有没有导入 AGENTS.md：只认单独写着的那一个', () => {
  const has = (text: string, rel = 'AGENTS.md') => importsDoc(text, '@{path}', rel)
  assert.ok(has('# 说明\n@AGENTS.md\n'))
  assert.ok(has('照 @./AGENTS.md 来'))
  assert.ok(has('@../AGENTS.md', '../AGENTS.md'))
  for (const no of ['', '见 AGENTS.md', '`@AGENTS.md`', '```\n@AGENTS.md\n```\n', 'a@AGENTS.md', '@AGENTS.md.bak'])
    assert.ok(!has(no), no)
})
