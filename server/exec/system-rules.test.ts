/**
 * 旧对话也要拿到新规则（ADR 0015 决策 3）：
 * - 同一个对话里用户换句话说，系统提示词必须逐字节一样（变一个字缓存就从头重算）；
 * - 系统提示词定死在第一轮的 CLI（Codex），续接时只把变了的段落补进消息，没变一个字不多。
 * 走真的 resolveTarget + prepareLaunch（开跑前那一段），不起 CLI。
 * 运行：npx tsx --test server/exec/system-rules.test.ts
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CliEvent } from './parsers.ts'
import type { RealContext } from './real-context.ts'

const home = mkdtempSync(path.join(tmpdir(), 'system-rules-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
const projectDir = path.join(home, 'proj')
mkdirSync(projectDir, { recursive: true })
after(() => rmSync(home, { recursive: true, force: true }))

const { getCli } = await import('../../shared/clis.ts')
const { Agent, Project, Task } = await import('../../shared/schema.ts')
const { getSettings } = await import('../settings.ts')
const { prepareLaunch, resolveTarget } = await import('./run-setup.ts')
const { pickSession } = await import('./session-pick.ts')
const { withLangSystemPrompt } = await import('./prompt-lang-inject.ts')
const { rememberSent } = await import('../../shared/prompt/delta.ts')
const { getLang, setLang } = await import('../../shared/i18n.ts')
const { dataPath, writeJsonAtomic } = await import('../store.ts')

const at = '2026-12-01T00:00:00.000Z'
const agentOf = (cli: string, instructions: string) =>
  Agent.parse({
    id: 'a1',
    name: '开发',
    cli,
    instructions,
    skills: ['coding-standards'],
    createdAt: at,
    updatedAt: at,
  })
const project = Project.parse({ id: 'p1', name: '示例', path: projectDir, createdAt: at, updatedAt: at })
const settings = await getSettings()

/** 一个对话，一轮轮往下开：每轮返回这次的系统提示词（和交给 CLI 的一样，含语言规则）和这一轮的消息 */
function conversation(cli: string) {
  const task = Task.parse({
    id: `t-${cli}-${Math.random().toString(36).slice(2, 8)}`,
    projectId: 'p1',
    title: '示例对话',
    mode: 'chat',
    agentId: 'a1',
    status: 'running',
    createdAt: at,
    updatedAt: at,
  })
  const turn = async (
    text: string,
    o: { role?: string; events?: CliEvent[]; op?: 'compact'; fresh?: string; session?: string } = {},
  ) => {
    task.messages.push({ id: `m${task.messages.length}`, role: 'user', agentId: '', step: '', text, tools: [], at })
    const agent = agentOf(cli, o.role ?? '按甲做法做事')
    const ctx = {
      task,
      agents: [agent],
      workflows: [],
      project,
      settings: { ...settings, clis: { ...settings.clis, [cli]: { ...settings.clis[cli], enabled: true } } },
      clis: [],
      prompt: text,
      signal: new AbortController().signal,
      changed: () => {},
      newId: () => 'n',
      isGit: false,
    } as unknown as RealContext
    const call = {
      agentId: 'a1',
      sessionKey: 'a1',
      prompt: `## 用户这次的消息\n${text}`,
      ...(o.fresh ? { fresh: o.fresh } : {}),
      // 平时的一轮都挂着编排工具（守卫靠它装），压缩这类操作不挂
      ...(o.op ? { op: { kind: o.op } } : { orch: { helper: false } }),
    } as Parameters<typeof resolveTarget>[1]
    const target = await resolveTarget(ctx, call)
    if (target.error !== undefined) throw new Error(target.error)
    const picked = pickSession({
      task,
      sessionKey: 'a1',
      cwd: projectDir,
      chat: true,
      op: !!o.op,
      prewarm: false,
      def: target.def,
      cliId: cli,
      model: target.model,
      effort: target.effort,
      retryCarry: '',
    })
    const launch = await prepareLaunch(ctx, call, target, {
      step: '',
      chat: true,
      op: call.op,
      resume: picked.resume,
      fork: picked.fork,
      carry: picked.carry,
      windowFor: () => 200_000,
    })
    const { build } = await withLangSystemPrompt(target.def, launch.build, {})
    const argv = target.def.buildArgs(build)
    // CLI 报的事件：开了会话、收下这一轮
    const session = o.session ?? task.sessions.a1 ?? 's1'
    const on = launch.system.onEvent((ev) => {
      if (ev.type === 'session') task.sessions.a1 = ev.id
      if (ev.type === 'compacted') launch.system.compacted()
    })
    for (const ev of o.events ??
      ([
        { type: 'session', id: session },
        { type: 'turn', id: 'u1' },
      ] as CliEvent[]))
      on(ev)
    task.rewind = undefined
    return { system: build.systemPrompt ?? '', input: launch.input, argv, skillsRpc: build.skillsRpc }
  }
  return { task, turn }
}

test('同一个对话连着几轮、每轮话不一样（含点名技能）：系统提示词逐字节相同，点名的说明在这一轮的消息里', async () => {
  for (const cli of ['claude', 'codex', 'pi']) {
    const c = conversation(cli)
    const one = await c.turn('先看看目录结构')
    const two = await c.turn('按技能 brainstorming 想三个方案', { fresh: '完整的' })
    const three = await c.turn('选第二个，接着做', { fresh: '完整的' })
    assert.ok(one.system.includes('按甲做法做事'), cli)
    assert.equal(two.system, one.system, `${cli}：点名技能不能动系统提示词`)
    assert.equal(three.system, one.system, cli)
    assert.doesNotMatch(one.system, /用户点名的技能/)
    // 说明在消息里，写的路径真的有
    const file = /用户点名的技能 `brainstorming`（`(.+?)`）/.exec(two.input)?.[1]
    assert.ok(file && existsSync(file), `${cli}：${two.input}`)
    // 目录也交给了 CLI；Pi 会把收到的技能列进自己的系统提示词，点名的不交，让它按消息里的路径读
    const given = JSON.stringify([two.argv, two.skillsRpc])
    const dir = path.dirname(path.dirname(file)).split('/.claude')[0]
    assert.equal(given.includes(dir), !getCli(cli)!.runSkills?.inSystemPrompt, cli)
    // 没点名的轮次一个字都不多
    for (const r of [one, three]) assert.doesNotMatch(r.input, /用户点名的技能|规则更新/, cli)
    assert.ok(three.input.startsWith('## 用户这次的消息\n选第二个，接着做'), cli)
  }
})

test('改了角色后续接：Claude Code、Pi 换新的系统提示词，不往消息里补', async () => {
  for (const cli of ['claude', 'pi']) {
    const c = conversation(cli)
    await c.turn('一')
    const two = await c.turn('二', { role: '按乙做法做事' })
    assert.match(two.system, /按乙做法做事/)
    assert.doesNotMatch(two.input, /按乙做法做事|规则更新/)
    assert.equal(c.task.promptSent, undefined, '不用记')
  }
  assert.ok((await conversation('claude').turn('一')).argv.join(' ').includes('--system-prompt-snapshot off'))
})

test('改了角色后续接 Codex：只补角色那一段，补一次；没变时消息里什么都不多', async () => {
  const c = conversation('codex')
  await c.turn('一')
  const same = await c.turn('二')
  assert.doesNotMatch(same.input, /规则更新|按甲做法做事/)
  const changed = await c.turn('三', { role: '按乙做法做事' })
  assert.match(changed.input, /^## 规则更新\n以下替换之前的同名规则/)
  assert.match(changed.input, /<规则 名称="角色设定">\n按乙做法做事/)
  assert.doesNotMatch(changed.input, /名称="(搜索规范|截图和临时文件放哪|回复语言)"/, '没变的不补')
  assert.ok(changed.input.indexOf('</规则>') < changed.input.indexOf('## 用户这次的消息'), '用户的话在后面')
  const after = await c.turn('四', { role: '按乙做法做事' })
  assert.doesNotMatch(after.input, /规则更新/, '补过就不再补')
  // 改回去也算变：会话里最近一次说的是乙
  assert.match((await c.turn('五')).input, /<规则 名称="角色设定">\n按甲做法做事/)
})

test('全局说明、称呼、语言各是一段：改哪段补哪段，删掉的说明作废', async () => {
  const c = conversation('codex')
  await c.turn('一')
  settings.userName = '小明'
  const named = await c.turn('二')
  assert.match(named.input, /<规则 名称="怎么称呼用户">[\s\S]*小明/)
  assert.doesNotMatch(named.input, /按甲做法做事/)
  settings.userName = ''
  assert.match((await c.turn('三')).input, /不要再照着做的规则：「怎么称呼用户」/)
  await writeJsonAtomic(dataPath('config/deploy.json'), { agentsMd: '所有项目：提交前先跑测试', clis: ['codex'] })
  assert.match((await c.turn('四')).input, /<规则 名称="全局说明">[\s\S]*提交前先跑测试/)
  rmSync(dataPath('config/deploy.json'))
  await c.turn('五')
  const lang = getLang()
  setLang(lang === 'zh' ? 'en' : 'zh')
  const other = await c.turn('六')
  setLang(lang)
  assert.match(other.input, /<规则 名称="回复语言">/)
  assert.doesNotMatch(other.input, /按甲做法做事|提交前先跑测试/)
})

test('Codex 补的那段没交到 CLI：不算补过，下一轮照旧补', async () => {
  const c = conversation('codex')
  await c.turn('一')
  // 会话接上了，这一轮没开起来（没有 turn 事件）
  await c.turn('二', { role: '按乙做法做事', events: [{ type: 'session', id: 's1' }] as CliEvent[] })
  assert.match((await c.turn('三', { role: '按乙做法做事' })).input, /<规则 名称="角色设定">\n按乙做法做事/)
})

test('升级前开的 Codex 会话没记过：第一轮不重发全文，从这一轮起有改动就补', async () => {
  const c = conversation('codex')
  c.task.sessions.a1 = 's1'
  const first = await c.turn('升级后的第一句')
  assert.doesNotMatch(first.input, /规则更新|按甲做法做事/)
  assert.match((await c.turn('再来', { role: '按乙做法做事' })).input, /<规则 名称="角色设定">\n按乙做法做事/)
})

test('压缩过：Codex 换上了压缩那次启动传的系统提示词，之后只补这之后的改动', async () => {
  const c = conversation('codex')
  await c.turn('一')
  // 引擎跑完一轮记下规则段落，不能把系统提示词那份冲掉
  c.task.promptSent = rememberSent(c.task.promptSent, 'a1', { session: 's1', hashes: { '## 甲': 'x' }, turns: 0 })
  // 改了角色后手动压缩：这一轮只发压缩命令，不补；压缩完会话里已经是新角色
  const compact = await c.turn('/compact', {
    role: '按乙做法做事',
    op: 'compact',
    events: [{ type: 'session', id: 's1' }, { type: 'turn', id: 'u' }, { type: 'compacted' }] as CliEvent[],
  })
  assert.doesNotMatch(compact.input, /规则更新/)
  assert.deepEqual(c.task.promptSent?.a1.hashes, {}, '规则段落的记录作废，下一轮发完整提示')
  assert.equal(c.task.promptSent?.a1.session, '')
  assert.doesNotMatch((await c.turn('二', { role: '按乙做法做事' })).input, /规则更新/, '压缩后已经是新的')
  assert.match((await c.turn('三', { role: '按丙做法做事' })).input, /按丙做法做事/)
})

test('撤回、分叉到补发之前：补过的那条被截掉了，要重新补', async () => {
  const c = conversation('codex')
  await c.turn('一')
  await c.turn('二', { role: '按乙做法做事' })
  c.task.rewind = {
    through: { session: 's1', id: 'u1', end: '' },
    session: 's1',
    latest: false,
    cut: null,
  } as unknown as typeof c.task.rewind
  const forked = await c.turn('换个说法', { role: '按乙做法做事', session: 's2' })
  assert.match(forked.input, /<规则 名称="角色设定">\n按乙做法做事/)
  assert.doesNotMatch((await c.turn('接着', { role: '按乙做法做事' })).input, /规则更新/)
})

test('角色改过又改回去，再撤回到两次之间：会话里最近一次说的是旧的那版，要再补', async () => {
  const c = conversation('codex')
  const rewind = (id: string, session: string) =>
    (c.task.rewind = { through: { session, id, end: '' }, session, latest: false, cut: null } as never)
  await c.turn('一')
  await c.turn('二', { role: '按乙做法做事' })
  await c.turn('三', { role: '按乙做法做事' })
  // 改回甲，同时撤回第三句：留下的第二句里说的是乙
  rewind('u2', 's1')
  assert.match((await c.turn('换个说法', { session: 's2' })).input, /<规则 名称="角色设定">\n按甲做法做事/)
  assert.doesNotMatch((await c.turn('接着')).input, /规则更新/)
  // 撤回后上下文骤降会被当成 CLI 悄悄压缩过：补过哪几段照样记着，再撤回一次还要补
  rewind('u4', 's2')
  await c.turn('再换', {
    session: 's3',
    events: [{ type: 'session', id: 's3' }, { type: 'turn', id: 'u' }, { type: 'compacted' }] as CliEvent[],
  })
  rewind('u4', 's3')
  assert.match((await c.turn('又换', { session: 's4' })).input, /<规则 名称="角色设定">\n按甲做法做事/)
})

test('Command Code 照旧：角色在第一条消息里，变了整段补发；只点名技能不重发角色', async () => {
  const c = conversation('commandcode')
  assert.match((await c.turn('一')).input, /^## 你的角色\n/)
  const named = await c.turn('按技能 brainstorming 想想', { fresh: '完整的' })
  assert.match(named.input, /用户点名的技能 `brainstorming`/)
  assert.doesNotMatch(named.input, /你的角色/)
  assert.match((await c.turn('三', { role: '按乙做法做事' })).input, /^## 你的角色（已更新/)
})
