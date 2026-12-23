import assert from 'node:assert/strict'
import test from 'node:test'
import { Settings } from '@shared/schema'
import { mergePatch, type SettingsPatch } from '@shared/setting-fields/patch'
import { adopt, openForm, pendingPatch, saved, type FormState } from './draft-sync'
import type { SettingsDraft } from './settings-value'

const api = (id: string, name = id) => ({
  id,
  name,
  protocol: 'openai-chat',
  baseUrl: 'https://api.test/v1',
  models: ['m'],
})
const start = Settings.parse({
  userName: '原来',
  apis: [api('a'), api('b')],
  githubSources: [
    { id: 'origin', enabled: true },
    { id: 'api', enabled: true },
  ],
  clis: { codex: { enabled: true, env: [{ key: 'A', value: '1' }] } },
  grantRemember: { push: true, delete: false },
})
/** 服务端合并 */
const merge = (s: Settings, p: SettingsPatch) => Settings.parse(mergePatch(s, p))
/** 用户在表单上改 */
const type = (f: FormState, fn: (d: SettingsDraft) => void): FormState => {
  const cur = structuredClone(f.cur)
  fn(cur)
  return { ...f, cur }
}

test('只提交改了的字段；表里去掉一条写成 null；数字填错的不提交', () => {
  let f = openForm(start)
  assert.deepEqual(pendingPatch(f), {})
  f = type(f, (d) => {
    d.general.userName = '小明 '
    d.general.backgroundLimit = '填错了'
    d.clis.codex.autoCompact = 50
    d.form.grantRemember = { push: true }
  })
  const patch = pendingPatch(f)
  assert.deepEqual(patch, {
    userName: '小明',
    clis: { codex: { autoCompact: 50 } },
    grantRemember: { delete: null },
  })
  assert.deepEqual(merge(start, patch).grantRemember, { push: true })
  // Agent 没拖过顺序就是空的：不能把停用的排到最后再当成用户拖的顺序，打开它之后会留在最后
  assert.deepEqual(openForm(merge(start, { clis: { claude: { enabled: false } } })).cur.cliOrder, [])
})

test('别处改了设置：没动过的跟着变，正在改的留着；列表按 id 逐条算', () => {
  const mine = type(openForm(start), (d) => {
    d.general.userName = '我正在改'
    d.form.apis[0].name = '我改的 a'
    d.clis.codex.envText = 'A=1\nB='
  })
  const theirs = merge(start, {
    userName: '别处改的',
    openBrowser: false,
    githubSources: [...start.githubSources].reverse(),
    apis: [api('a'), api('b', '别处改的 b'), api('c')] as Settings['apis'],
    clis: { codex: { command: '/npm/codex' } },
  })
  const f = adopt(mine, theirs)
  assert.equal(f.cur.general.userName, '我正在改')
  assert.equal(f.cur.general.openBrowser, false)
  assert.deepEqual(
    f.cur.form.apis.map((a) => a.name),
    ['我改的 a', '别处改的 b', 'c'],
  )
  assert.deepEqual(f.cur.form.githubSources, theirs.githubSources)
  assert.equal(f.cur.clis.codex.command, '/npm/codex')
  assert.equal(f.cur.clis.codex.envText, 'A=1\nB=')
  // 再存就只剩自己改的，别处改的不会被写回去
  const patch = pendingPatch(f)
  assert.deepEqual(Object.keys(patch).sort(), ['apis', 'clis', 'userName'])
  assert.deepEqual(patch.clis, {
    codex: {
      env: [
        { key: 'A', value: '1' },
        { key: 'B', value: '' },
      ],
    },
  })
})

test('存好以后：输入框里敲的空格、注释原样留着，不会没完没了地再存；路上又改的、改回去的接着存', () => {
  const sent = type(openForm(start), (d) => {
    d.general.userName = '小明 '
    d.general.longPasteChars = '100'
    d.clis.codex.envText = '# 说明\nA=1\nC=3'
  })
  const patch = pendingPatch(sent)
  // 发出去之后又改：名字接着敲，数字改回原来的
  const typed = type(sent, (d) => {
    d.general.userName = '小明 你好'
    d.general.longPasteChars = '5000'
  })
  // 回来的整份里还有别处刚改的
  const server = merge(start, { ...patch, openBrowser: false })
  const f = saved(typed, sent.cur, patch, server)
  assert.equal(f.cur.general.openBrowser, false)
  assert.equal(f.cur.clis.codex.envText, '# 说明\nA=1\nC=3')
  assert.deepEqual(pendingPatch(f), { userName: '小明 你好', longPasteChars: 5000 })

  const quiet = saved(sent, sent.cur, patch, server)
  assert.deepEqual(pendingPatch(quiet), {})
  assert.equal(quiet.cur.general.userName, '小明 ')
  // 之后别处改了同一项：已经存好的不算「正在改」，跟着变
  assert.equal(adopt(quiet, merge(server, { userName: '别处改的' })).cur.general.userName, '别处改的')
})

test('刚填的密钥：存好后服务端只回末四位，这个窗口里照样显示填的那个；别处换了密钥才跟着变', () => {
  const masked = (s: Settings, tail: string): Settings => ({
    ...s,
    apis: s.apis.map((a) => (a.id === 'a' ? { ...a, apiKey: `••••${tail}` } : a)),
    clis: { ...s.clis, codex: { ...s.clis.codex, env: [{ key: 'X_TOKEN', value: '••••zzzz' }] } },
  })
  const typed = 'typed-by-user-1234'
  let f = type(openForm(start), (d) => {
    d.form.apis[0].apiKey = typed
    d.clis.codex.envText = 'X_TOKEN=typed-token-zzzz'
  })
  const patch = pendingPatch(f)
  const server = masked(merge(start, patch), '1234')
  f = saved(f, f.cur, patch, server)
  // 换成遮过的话，正在往后面接着敲的字会接在圆点后面
  assert.equal(f.cur.form.apis[0].apiKey, typed)
  assert.equal(f.cur.clis.codex.envText, 'X_TOKEN=typed-token-zzzz')
  assert.deepEqual(pendingPatch(f), {})
  // 存好后页面自己的那份设置也会推过来，内容一样
  f = adopt(f, structuredClone(server))
  assert.equal(f.cur.form.apis[0].apiKey, typed)
  assert.deepEqual(pendingPatch(f), {})
  f = adopt(f, masked(server, '9999'))
  assert.equal(f.cur.form.apis[0].apiKey, '••••9999')
  assert.deepEqual(pendingPatch(f), {})
})
