/**
 * 界面检查分片：回复边写边显示（web/src/lib/markdown/live-blocks.ts、paint.ts）。
 * 真服务端 + 假 CLI 按录像慢慢吐一段长回复：
 * ① 写着的时候选中前面一段话，再来几次推送、一直到写完，选区还在、那段话还是原来的节点；
 * ② 写完的代码块还在输出时就能复制，点过的「折行」不会被下一次推送打回去；
 * ③ 写完后代码高亮、表格、涉及的代码都在，正文和重新打开时画的一样；
 *    前面读文件的过程这时收成折叠条，选中的那段话也还是原来的节点。
 */

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { CART_CONVERSATION } from './task-page.mjs'

const PICKED = '这一段在开头，写着的时候把它选中。'
const CODE = 'const total = items.length\nconst price = 12'
const REPLY = `${PICKED}

- 第一项
- 第二项，看 \`web/src/cart.ts\`

\`\`\`ts
${CODE}
\`\`\`

| 名称 | 数量 |
| --- | --: |
| 角标 | 3 |

${Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 段说明，**重点**放在前面，后面补几句细节凑够一行的长度。`).join('\n\n')}

### 涉及的代码

- \`web/src/cart.ts\` 角标
`
/** 每隔这么久吐一小段：整段写 6 秒左右，够选中、复制、折行各来一遍 */
const GAP_MS = 100
const PARTS = 60

/** 一轮录像：先读一个文件，再把正文切成小段按时间吐（scripts/fake-cli/replay.mjs 默认 10 倍速，时间要乘回去） */
function recording(text) {
  const session_id = 'live-reply'
  const size = Math.ceil(text.length / PARTS)
  const parts = Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size))
  const end = (parts.length + 1) * GAP_MS * 10
  const event = (_t, e) => ({ _t, type: 'stream_event', event: e, session_id })
  const usage = { input_tokens: 10, output_tokens: 200 }
  const read = { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'web/src/cart.ts' } }
  const got = { type: 'tool_result', tool_use_id: 'read-1', content: CODE }
  return [
    { _t: 0, type: 'system', subtype: 'init', session_id, model: 'claude-replay', cwd: '/work' },
    { _t: 0, type: 'assistant', message: { id: 'm0', role: 'assistant', content: [read] }, session_id },
    { _t: 0, type: 'user', message: { role: 'user', content: [got] }, session_id },
    event(0, { type: 'message_start', message: { id: 'm1', model: 'claude-replay', usage: { input_tokens: 10 } } }),
    event(0, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ...parts.map((x, i) =>
      event((i + 1) * GAP_MS * 10, {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: x },
      }),
    ),
    {
      _t: end,
      type: 'assistant',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] },
      session_id,
    },
    { _t: end, type: 'result', subtype: 'success', is_error: false, result: text, session_id, usage },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n')
}

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { base, check, errors } = api
  const real = api.api
  const cart = (await real.call('GET', '/tasks')).find((x) => x.title.startsWith(CART_CONVERSATION))
  const file = path.join(real.tmp, 'live-reply.jsonl')
  writeFileSync(file, recording(REPLY))
  writeFileSync(`${real.log}.replay-src`, file)
  const task = await real.call('POST', '/tasks', {
    projectId: cart.projectId,
    mode: 'agent',
    agentId: cart.agentId,
    cli: 'claude',
    prompt: '写一段长回复',
  })
  const p = await api.page({ width: 1280, height: 860 })
  const url = `${base}#/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.id)}`
  await p.goto(url)
  const md = (page) => page.locator('.chat-md').filter({ hasText: PICKED })
  const shown = () => md(p).evaluate((el) => el.textContent.length)
  /** 等正文比 from 长：又收到了推送 */
  const grown = async (from, why) => {
    await p
      .waitForFunction(
        ([text, n]) =>
          [...document.querySelectorAll('.chat-md')].some(
            (el) => el.textContent.includes(text) && el.textContent.length > n,
          ),
        [PICKED, from],
        { timeout: 8000 },
      )
      .catch(() => errors.push(why))
    return shown()
  }
  const code = md(p).locator('.md-code').first()
  await md(p)
    .locator('table')
    .waitFor({ timeout: 20000 })
    .catch(() => errors.push('边写边显示：没有画出写着的回复'))

  // ① 选中开头那段
  await md(p).evaluate((el, text) => {
    const first = [...el.querySelectorAll('p')].find((x) => x.textContent === text)
    window.__picked = first
    getSelection().selectAllChildren(first)
  }, PICKED)
  const kept = () => p.evaluate(() => ({ text: getSelection().toString(), same: !!window.__picked?.isConnected }))
  const keeps = async (when) => {
    const now = await kept()
    if (now.text !== PICKED || !now.same)
      errors.push(`边写边显示：${when}，选中的文字没了（选区「${now.text}」，节点${now.same ? '还在' : '换掉了'}）`)
  }
  // ② 折行、复制都在还没写完时点
  await code.locator('[data-wrap]').first().dispatchEvent('click')
  let n = await shown()
  for (let i = 0; i < 3; i++) n = await grown(n, '边写边显示：写到一半没有新的推送')
  await keeps('又来了几次推送')
  if (!(await code.evaluate((el) => el.hasAttribute('data-wrap'))))
    errors.push('边写边显示：点过的「折行」被推送打回去了')
  await code.locator('[data-copy]').dispatchEvent('click')
  await p
    .waitForFunction((want) => navigator.clipboard.readText().then((x) => x.trim() === want), CODE, { timeout: 3000 })
    .catch(() => errors.push('边写边显示：还在写的时候复制代码块，剪贴板里不是那段代码'))
  if ((await real.call('GET', `/tasks/${task.id}`)).status !== 'running')
    errors.push('边写边显示：点完时回复已经写完了，这一步没测到')
  await check(p, '边写边显示-选中')

  // ③ 写完：整段画最后一次
  await real.waitDone(task.id)
  await md(p)
    .locator('.hljs-keyword')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('边写边显示：写完后代码没有高亮'))
  await p
    .locator('[data-fold]')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('边写边显示：写完后读文件的过程没有收成折叠条'))
  await keeps('写完、过程收起以后')
  await md(p)
    .locator('details.md-refs')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('边写边显示：写完后没有「涉及的代码」'))
  await check(p, '边写边显示-写完', ['复制'])
  const again = await p.context().newPage()
  await again.goto(url)
  await again.locator('.hljs-keyword').first().waitFor({ timeout: 15000 })
  // 折行是在这个页面上点的，比之前去掉
  const plain = (page) =>
    md(page).evaluate((el) => {
      const copy = el.cloneNode(true)
      for (const x of copy.querySelectorAll('*'))
        for (const { name } of [...x.attributes]) if (name !== 'class' && name !== 'href') x.removeAttribute(name)
      copy.normalize()
      return copy.innerHTML
    })
  if ((await plain(p)) !== (await plain(again))) errors.push('边写边显示：写完后的正文和重新打开时画的不一样')
  await check(again, '边写边显示-重新打开')
})
