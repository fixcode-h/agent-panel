import assert from 'node:assert/strict'
import test from 'node:test'
import { byName, nearRoot } from './near.ts'

const p = (id: string, root: string, name = id) => ({ id, name, root })
const ids = (r: ReturnType<typeof nearRoot<{ id: string; root: string }>>) =>
  'hit' in r ? `${r.how}:${r.hit.id}` : 'many' in r ? r.many.map((x) => x.id).join() : 'none'

test('在项目里取最近的一个；不在时下面正好一个才用它，好几个列出来', () => {
  const list = [p('game', '/work/Game'), p('tool', '/work/Game/Tools/x/'), p('docs', '/work/docs')]
  const at = (cwd: string) => ids(nearRoot(cwd, list, { win: false, home: '/home/me' }))
  assert.equal(at('/work/Game/Source'), 'inside:game')
  assert.equal(at('/work/Game/Tools/x/src'), 'inside:tool')
  // 名字只是开头相同的不算在里面
  assert.equal(at('/work/Game2'), 'none')
  assert.equal(at('/work'), 'game,tool,docs')
  assert.equal(ids(nearRoot('/work', [list[2]!], { win: false })), 'below:docs')
  // 同一个目录建了两个项目：不替用户选
  assert.equal(ids(nearRoot('/a/src', [p('one', '/a'), p('two', '/a/')], { win: false })), 'one,two')
})

test('用户目录、它的上级和盘符根不往下找，项目就建在那里时照样认', () => {
  const list = [p('a', '/home/me/a')]
  for (const cwd of ['/home/me', '/home', '/'])
    assert.equal(ids(nearRoot(cwd, list, { win: false, home: '/home/me/' })), 'none', cwd)
  assert.equal(ids(nearRoot('F:\\', [p('a', 'F:\\a')], { win: true, home: 'C:\\Users\\me' })), 'none')
  assert.equal(ids(nearRoot('/home/me', [p('home', '/home/me')], { win: false, home: '/home/me' })), 'inside:home')
})

test('Windows 路径不分大小写，两种斜杠都认；别的系统分大小写', () => {
  const list = [p('g', 'F:\\Work\\Game')]
  assert.equal(ids(nearRoot('f:/work/game/Source', list, { win: true })), 'inside:g')
  assert.equal(ids(nearRoot('\\\\srv\\share\\g\\src', [p('s', '//SRV/share/g')], { win: true })), 'inside:s')
  assert.equal(ids(nearRoot('/work/game', [p('g', '/work/Game')], { win: false })), 'none')
})

test('project 参数：id、名字、路径都行，重名和对不上的不猜', () => {
  const list = [p('1', 'F:\\Work\\Game', 'Game'), p('2', 'F:\\Work\\Old', 'Same'), p('3', 'F:\\Work\\New', 'same')]
  const find = (w: string) => byName(w, list, { win: true })?.id
  assert.equal(find('2'), '2')
  assert.equal(find(' game '), '1')
  assert.equal(find('f:/work/game/Game.uproject'), '1')
  assert.equal(find('Same'), undefined)
  assert.equal(find('Work'), undefined)
  assert.equal(find(''), undefined)
})
