/**
 * 界面检查分片：「AI 优化」弹窗里的回复（web/src/components/assist/AssistReply.tsx）。
 * 真服务端 + 假 CLI 按录像慢慢吐一轮：思考、说明、读文件、跑命令，最后交出结果。
 * ① 生成中：思考、说明、工具行、进度都和回复头的名字对齐，前面留出图标那一列（和普通对话一样）；
 * ② 内容长到要滚动时，回复头吸在消息区顶边，上面不漏出滚过去的内容；
 * ③ 生成完：正文还在原来的位置，不往旁边跳；「格式校验通过」也在这条线上。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard, stickyLeakProblems } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'

const SAID = '先看这个技能现在怎么写的，再补步骤。'
const THOUGHT = '先读技能的正文，再看它引用了哪些文件。'
/** 行数多到要滚动：回复头吸顶时也要看 */
const COMMANDS = Array.from({ length: 18 }, (_, i) => `ls -la skills/code-review/part-${i + 1}`)
const DONE = '步骤补具体了，写清了每一步看什么。'
const DRAFT = {
  name: 'code-review',
  content: '---\nname: code-review\ndescription: 审查改动，指出风险和遗漏的测试\n---\n\n逐个文件看改动，先说结论。\n',
}
/** 过程出来以后停这么久再交结果：够量位置、截图 */
const HOLD_MS = 6000

/** 一轮录像（scripts/fake-cli/replay.mjs 默认 10 倍速，时间要乘回去） */
function recording() {
  const session_id = 'assist-reply'
  const say = (_t, id, content) => ({ _t, type: 'assistant', message: { id, role: 'assistant', content }, session_id })
  const event = (e) => ({ _t: 0, type: 'stream_event', event: e, session_id })
  const got = (_t, id, content) => ({
    _t,
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
    session_id,
  })
  const text = `${DONE}\n\n\`\`\`json\n${JSON.stringify(DRAFT)}\n\`\`\``
  const end = HOLD_MS * 10
  return [
    { _t: 0, type: 'system', subtype: 'init', session_id, model: 'claude-replay', cwd: '/work' },
    // 思考只认流式的增量：整条消息里的那份面板不再重复收
    event({ type: 'message_start', message: { id: 'm0', model: 'claude-replay', usage: {} } }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: THOUGHT } }),
    say(0, 'm0', [
      { type: 'thinking', thinking: THOUGHT },
      { type: 'text', text: SAID },
    ]),
    say(0, 'm1', [
      { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'skills/code-review/SKILL.md' } },
    ]),
    got(0, 'read-1', '逐个文件看改动，先说结论，再列问题。'),
    ...COMMANDS.flatMap((command, i) => [
      say(0, `r${i}`, [{ type: 'tool_use', id: `run-${i}`, name: 'Bash', input: { command } }]),
      got(0, `run-${i}`, 'SKILL.md'),
    ]),
    say(end, 'm3', [{ type: 'text', text }]),
    { _t: end, type: 'result', subtype: 'success', is_error: false, result: text, session_id, usage: {} },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n')
}

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await seedDemo(api)
  const dir = path.join(api.dataDir, 'user-skills/code-review')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), DRAFT.content)
  const file = path.join(api.tmp, 'assist-reply.jsonl')
  writeFileSync(file, recording())
  writeFileSync(`${api.log}.replay-src`, file)

  const p = await page({ width: 1440, height: 900 })
  await p.goto(`${base}#/library`)
  await p
    .getByRole('button', { name: /code-review/ })
    .first()
    .click()
  await p.getByRole('button', { name: 'AI 优化' }).click()
  const dlg = p.getByRole('dialog')
  await dlg.getByRole('textbox', { name: '描述' }).fill('步骤写得再具体一些')
  await p.keyboard.press('Enter')

  /** 各样东西的左边缘：回复头的图标和名字、正文、思考、工具行、最下面的进度或结果 */
  const lefts = (tail) =>
    dlg.evaluate((el, last) => {
      const chat = el.querySelector('section')
      const x = (node) => node && Math.round(node.getBoundingClientRect().left)
      const byText = (sel, text) => [...chat.querySelectorAll(sel)].find((n) => n.textContent.includes(text))
      const head = chat.querySelector('[data-reply-head="row"]')
      return {
        edge: x(chat),
        icon: x(head?.children[0]),
        name: x(head?.children[1]),
        rows: {
          正文: x(chat.querySelector('.chat-md')),
          思考: x(byText('button', '思考过程')),
          工具行: x(chat.querySelector('.proc-list > *')),
          [last]: x(byText('span', last)),
        },
      }
    }, tail)
  /** 都要和名字在同一条竖线上，前面留出图标那一列 */
  const aligned = (at, when) => {
    if (!(at.name - at.icon >= 24)) errors.push(`AI优化：${when}，回复头的图标和名字没分开（${JSON.stringify(at)}）`)
    for (const [what, x] of Object.entries(at.rows))
      if (x === undefined || Math.abs(x - at.name) > 2)
        errors.push(`AI优化：${when}，「${what}」左边是 ${x}，没和回复头的名字（${at.name}）对齐`)
  }

  await dlg
    .getByText(COMMANDS.at(-1))
    .waitFor({ timeout: 60000 })
    .catch(() => errors.push('AI优化：生成中没有显示工具行'))
  const live = await lefts('正在')
  aligned(live, '生成中')
  errors.push(...(await stickyLeakProblems(p, 'AI优化-生成中')))
  await check(p, 'AI优化-生成中', [SAID, '思考过程'])

  await dlg
    .getByText('格式校验通过')
    .waitFor({ timeout: 60000 })
    .catch(() => errors.push('AI优化：等不到结果'))
  const done = await lefts('格式校验通过')
  aligned(done, '生成完')
  if (done.rows.正文 !== live.rows.正文)
    errors.push(`AI优化：生成完正文往旁边跳了（${live.rows.正文} → ${done.rows.正文}）`)
  await check(p, 'AI优化-生成完', [DONE])
})
