#!/usr/bin/env node
/**
 * 测试用的假 CLI：按 Claude Code / Codex / Command Code / 自定义 CLI / Pi 的非交互输出格式吐事件，
 * 并在当前目录写一个文件，用来在没有安装或登录真实 CLI 的环境里测通执行流程。
 *
 * 任务描述里包含 FAIL 会以退出码 1 结束；包含 SLOW 会慢慢输出，方便测试「停止」。
 * 接口地址里带 down503、downnet 的，Claude Code 这一支报 503、断网，测试换备用供应商。
 * 设置环境变量 FAKE_CLI_LOG 后，每次调用的参数、目录和 stdin 会追加写进这个文件。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { execFileSync, spawnSync } from 'node:child_process'
import { wrapRequestIds } from './wrap-request.mjs'
import { CLI_OUTPUT, cliOutputFile } from './outputs.mjs'
import { askQuestions, askReport, askReview, askSummary, askVerdict, isAskReview } from './review-ask.mjs'
import { editScript, editsBeforeMerge } from './edits.mjs'
import * as oneshot from './oneshot-replies.mjs'

const args = process.argv.slice(2)
// FAKE_NO_OUTPUT_FILE：不写输出文件、收尾用的完成标记这些。它们不经过钩子直接落盘，P4 项目里只有 EDITS 照真的 CLI 那样改文件（./edits.mjs）
const writesOutput = !process.env.FAKE_NO_OUTPUT_FILE
// 角色设定（system prompt）的全文：面板会把长角色说明写成文件、只传 --append-system-prompt-file 路径
// （Windows 命令行长度上限），这时读文件内容；认角色（评审等）时和 args 一起看
const promptFileArg = args[args.indexOf('--append-system-prompt-file') + 1]
const systemText =
  args.includes('--append-system-prompt-file') && promptFileArg && existsSync(promptFileArg)
    ? readFileSync(promptFileArg, 'utf8')
    : ''
// Claude Code 和自定义 CLI 都输出 stream-json，Claude Code 带 -p，自定义 CLI 从 stdin 读任务描述、不带 -p；Pi 默认 --mode rpc
const kind =
  args[0] === 'app-server'
    ? 'codex'
    : args.includes('--mode')
      ? 'pi'
      : args.includes('stream-json')
        ? args.includes('-p')
          ? 'claude'
          : 'custom'
        : 'commandcode'
// 启动时就把面板 MCP 的地址记下（和真的 CLI 一样只读一次配置，见 panelMcpUrl）；没有面板工具的这一轮读不到，用到时再读
try {
  panelMcpUrl.atStart = panelMcpUrl()
} catch {
  // 配置文件不在：按没配处理
}
// Pi 的 RPC 模式：stdin 一行一条命令，stdout 一行一条记录（和 --mode json 的会话事件同一套）
const piRpc = kind === 'pi' && args.includes('--mode') && args[args.indexOf('--mode') + 1] === 'rpc'
// Pi 的插件命令（pi install / remove / update <来源>）：照真的改它自己的 settings.json 和包目录，界面检查的插件管理靠它。
// 更新：包目录里预先放了 .fake-next/（下一版的 package.json、CHANGELOG.md）就换上去
const PKG_COMMANDS = ['install', 'remove', 'update']
if (PKG_COMMANDS.includes(args[0]) && /^(npm|git):/.test(args.at(-1) ?? '')) {
  const [action, source] = [args[0], args.at(-1)]
  const piDir = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi/agent')
  const local = args.includes('-l')
  const file = local ? path.join(process.cwd(), '.pi/settings.json') : path.join(piDir, 'settings.json')
  let cfg = {}
  try {
    cfg = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // 还没有配置文件：从空的开始
  }
  const list = Array.isArray(cfg.packages) ? cfg.packages : []
  const name = source.startsWith('npm:') ? source.slice(4).replace(/(.)@[^@/]*$/, '$1') : ''
  const pkgDir = name ? path.join(piDir, 'npm/node_modules', name) : ''
  if (action === 'install') {
    if (!list.includes(source)) list.push(source)
    if (pkgDir && !existsSync(path.join(pkgDir, 'package.json'))) {
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    }
  } else if (action === 'remove') {
    if (list.includes(source)) list.splice(list.indexOf(source), 1)
  } else if (pkgDir && existsSync(path.join(pkgDir, '.fake-next'))) {
    for (const f of ['package.json', 'CHANGELOG.md'])
      if (existsSync(path.join(pkgDir, '.fake-next', f)))
        writeFileSync(path.join(pkgDir, f), readFileSync(path.join(pkgDir, '.fake-next', f)))
  }
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ ...cfg, packages: list }, null, 2))
  console.log(`${{ install: 'Installed', remove: 'Removed', update: 'Updated' }[action]} ${source}`)
  process.exit(0)
}
// 登录：按 FAKE_AUTH 把凭据文件写到各个 CLI 放凭据的地方（每次登录换一个邮箱），打印一个登录网址
const isLogin =
  (args[0] === 'auth' && args[1] === 'login') || args[0] === 'login' || (args[0] === '-p' && args[1] === 'hello')
if (isLogin && process.env.FAKE_AUTH) {
  const home = process.env.HOME
  const counter = `${process.env.FAKE_CLI_LOG}.login`
  const n = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1
  writeFileSync(counter, String(n))
  const email = `fake${n}@example.com`
  const put = (file, content) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  }
  const kind = process.env.FAKE_AUTH
  // 已经登录着的时候再登录：Command Code 只说一句 Already logged in 就退出（退出码 0），凭据文件一个字节都不改，
  // 输出还带 SGR 转义（真 CLI 是这么打的）。FAKE_AUTH_ALREADY 打开时模拟这条路，用来测面板的登录判定和 ANSI 剥离
  const already =
    process.env.FAKE_AUTH_ALREADY && kind === 'commandcode' && existsSync(path.join(home, '.commandcode', 'auth.json'))
  if (already) {
    process.stdout.write('\n✓ Authenticated\n\n')
    process.stdout.write(
      '\u001b[32m✓\u001b[39m \u001b[1mAlready logged in\u001b[22m，用户 \u001b[36mfake-user\u001b[39m\n\n',
    )
    process.stdout.write('\u001b[2mRun\u001b[22m \u001b[36mcmdc\u001b[39m \u001b[2mto get started.\u001b[22m\n\n')
    process.exit(0)
  }

  // 用户关掉了浏览器里的授权页：CLI 什么都没写，就以退出码 0 退出了（面板要报「没有找到登录凭据」）
  if (process.env.FAKE_AUTH_NO_CREDENTIALS) {
    process.stderr.write('Login cancelled, nothing saved.\n')
    process.exit(0)
  }
  process.stderr.write('Starting local login server on http://localhost:1455\n')
  process.stderr.write(`Open this URL in your browser: https://example.com/oauth/authorize?n=${n}\n`)
  await new Promise((r) => setTimeout(r, 300))
  if (kind === 'codex') {
    const jwt = `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`
    put(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'auth.json'), { tokens: { id_token: jwt, n } })
  } else if (kind === 'claude') {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')
    put(path.join(dir, '.credentials.json'), { claudeAiOauth: { accessToken: `tok-${n}` } })
    const file = path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json')
    const cur = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    put(file, { ...cur, oauthAccount: { emailAddress: email, organizationName: 'Org' } })
  } else put(path.join(home, '.commandcode', 'auth.json'), { apiKey: `key-${n}` })
  process.exit(0)
}
if (args.includes('--version')) {
  // 假 npm 「更新」过以后报告新版本
  let ver = '0.0.1'
  try {
    if (process.env.FAKE_CLI_LOG) ver = readFileSync(process.env.FAKE_CLI_LOG + '.ver', 'utf8').trim()
  } catch {
    // 文件不存在或读不了：按没有处理
  }
  console.log(`${kind}-fake ${ver}`)
  process.exit(0)
}

// Codex 的 app-server：按行读 JSON-RPC 请求，回答 initialize、model/list，并按 thread/start、turn/start 执行一轮；
// stdin 不关闭就一直等
let input = ''
// 评审这类只读子任务（角色设定里有「你负责独立评审」）：它的 input 里还带着子对话的用户原话（COMMIT、BEGIN_EDIT 这些场景标记），
// 不能让它跟着做场景动作，也不往子对话的工作目录里写文件。input 每轮都会换，所以写成函数、用时再算
const isReviewRole = () => [input, ...args, systemText].join('\n').includes('你负责独立评审')
let appThread = ''
let appResume = ''
// 换了目录续接的会话（Codex resumeAnyDir）：真的 Codex 会话里还留着之前的话，假的把那个会话第一轮的原话补在前面，
// 让 COMMIT、BEGIN_EDIT 这些场景标记照样认得出（以前换目录是开新会话带上之前的对话，标记在 input 里）
let appMoved = ''
let appCwd = ''
// 一个会话一个文件：几个对话同时跑时合记在一份里会互相盖掉，还会读到别人写了一半的内容
const codexThreadFile = (thread) =>
  `${process.env.FAKE_CLI_LOG ?? path.join(tmpdir(), 'fake-codex')}.codex-thread-${thread}.json`
const codexThread = (thread) => {
  const file = codexThreadFile(thread)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
}
/** 续接的会话换了目录时返回它第一轮的原话，没换（或是新会话）返回空 */
function codexThreadMoved(thread, cwd) {
  const t = thread && codexThread(thread)
  return t && cwd && t.cwd !== cwd ? t.first : ''
}
/** 记下这个会话的目录和第一轮原话，换了目录续接时把原话补在本轮前面 */
function codexTurnInput(text) {
  const first = codexThread(appThread)?.first ?? text
  writeFileSync(codexThreadFile(appThread), JSON.stringify({ cwd: appCwd || process.cwd(), first }))
  return appMoved ? `${appMoved}\n\n${text}` : text
}
let developer = ''
let policy = {}
// 插话收到的内容；Codex 的 turn/steer、Claude Code 执行中写进来的 user 消息
const steered = []
// 本轮已经处理过的收尾请求：同一个【收尾请求】既在本轮 input 里、又当插话进来时只合一次
let tookWrap = new Set()
// 本轮办完的、带【收尾请求】的插话条数：HOLD_STEER 用它判断「这一轮真的等到收尾请求的插话、并且办完了」。
// 只数带收尾请求的：别的插话（子对话状态上报、peer 消息）先到时，不能把这一轮提前放掉，
// 否则收尾请求又退化成新一轮 input，同步点就不准了。
// 必须随轮清空（见 startTurn）：steered 和它都是跨轮累积的，保活进程第二轮再带 HOLD_STEER 时
// 不清零就会「不等直接结束」，又变回这个场景要防的假同步
let steerCount = 0
/**
 * 用例要父对话「只说不做」一次（用户 2026-11-03 报：父对话回「现在合回」就结束这一轮，没调 finish_child）：
 * 用例写下 <FAKE_CLI_LOG>.skip-wrap，下一次收到收尾请求时不调用 finish_child、删掉这个文件并记一笔 via: 'skipped'。
 * 只跳一次，之后面板推来的提醒照常处理
 */
function skipWrapOnce(ids) {
  const flag = process.env.FAKE_CLI_LOG && `${process.env.FAKE_CLI_LOG}.skip-wrap`
  if (!flag || !ids.length || !existsSync(flag)) return false
  unlinkSync(flag)
  for (const id of ids)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.finish',
      JSON.stringify({ kind, id, via: 'skipped', at: Date.now() }) + '\n',
    )
  return true
}
/**
 * 结束前钩子（ADR 0049）：真的 Claude Code 在模型准备结束这一轮时跑 --settings 里的 Stop 钩子命令，
 * 输出 decision=block 就把 reason 交给模型、在同一轮里接着做。假 CLI 只在输入带 HOOK_MODE 时照做，
 * 别的用例照旧走面板一轮结束后的提醒（那条兜底还在，见 server/tasks/drive.ts）。
 * 返回拦住时的 reason；没拦、没配钩子返回 null。每次跑都记进 <FAKE_CLI_LOG>.hook，用例据此数钩子问了几次
 */
function claudeStopHook(active) {
  // 照真的 Claude Code 带上回复文字：转发脚本应当把它丢掉，面板不读
  const o = claudeRunHook('Stop', {
    hook_event_name: 'Stop',
    stop_hook_active: active,
    last_assistant_message: 'FAKE_TEXT',
  })
  const reason = o?.decision === 'block' ? String(o.reason ?? '') : null
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.hook',
      JSON.stringify({ active, block: reason !== null, reason }) + '\n',
    )
  return reason
}
/** 跑 --settings 里某个原生事件的钩子命令（Stop、PreToolUse……），返回它打印的 JSON；没配、出错返回 null */
function claudeRunHook(native, payload) {
  const at = args.indexOf('--settings')
  if (at < 0) return null
  let cmd
  try {
    cmd = JSON.parse(readFileSync(args[at + 1], 'utf8')).hooks?.[native]?.[0]?.hooks?.[0]?.command
  } catch {
    return null
  }
  if (!cmd) return null
  const r = spawnSync(cmd, { shell: true, encoding: 'utf8', timeout: 15000, input: JSON.stringify(payload) })
  try {
    return JSON.parse(r.stdout || 'null')
  } catch {
    return null
  }
}
/**
 * 工具前钩子：照真的 Claude Code，调用工具前先跑 PreToolUse；被拒绝时这次调用不执行，
 * 工具结果是一条带原因的报错（2.1.318 实测的原样：「PreToolUse:Bash hook error: <原因>」）。返回原因，没拒绝返回 null
 */
function claudePreTool(id, name, toolInput) {
  const o = claudeRunHook('PreToolUse', {
    hook_event_name: 'PreToolUse',
    tool_name: name,
    tool_input: toolInput,
    tool_use_id: id,
  })
  const d = o?.hookSpecificOutput
  if (d?.permissionDecision !== 'deny') return null
  const reason = String(d.permissionDecisionReason ?? '')
  out({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: id, content: `PreToolUse:${name} hook error: ${reason}`, is_error: true },
      ],
    },
  })
  return reason
}
/**
 * 被钩子拦住后接着做：像真的 Claude Code 一样把 reason 作为一条 user 消息交给模型（面板不把它画成用户消息），
 * 按 reason 算这一轮的下一句回复；再结束时又跑一次钩子（stop_hook_active=true），直到放行。返回最后一句回复
 */
function claudeHookLoop(reply) {
  let last = reply
  for (let n = 0; n < 5; n++) {
    const reason = claudeStopHook(n > 0)
    if (reason === null) return last
    out({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: `Stop hook feedback:\n${reason}` }] },
    })
    input = reason
    last = turnReply()
    out({ type: 'assistant', message: { id: `mh${n}`, content: [{ type: 'text', text: last }] } })
  }
  return last
}
/**
 * Codex 的钩子（ADR 0049 第三期）：真的 Codex 从 -c hooks.<事件>=[…] 读钩子，按命令内容算的哈希要先记成信任才会跑，
 * 没信任的静静地不跑。面板把信任随参数带过来（-c hooks.state={"<键>"={trusted_hash="<哈希>"}}，ADR 0104），
 * 不再用 config/batchWrite 写配置。假 CLI 照这个来：参数里带了、哈希对得上的才跑；
 * 万一还收到 config/batchWrite，记进 <FAKE_CLI_LOG>.trust，用例据此确认面板没有再写配置
 */
const codexTrusted = new Set()
/** Codex 向面板发的审批请求（ASK_CMD），按请求 id 等回答 */
const codexAsks = new Map()
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '-c' || !/^hooks\.state=/.test(args[i + 1] ?? '')) continue
  for (const m of args[i + 1].matchAll(/("(?:[^"\\]|\\.)*")=\{trusted_hash=("(?:[^"\\]|\\.)*")\}/g)) {
    const key = JSON.parse(m[1])
    const native = /:(\w+):0:0$/.exec(key)?.[1] ?? ''
    // 哈希要和 hooks/list 报的一样才算信任（真的 Codex 也是比哈希）
    if (JSON.parse(m[2]).replace(/_/g, '').toLowerCase() === `sha256:fake-${native.replace(/_/g, '')}`)
      codexTrusted.add(key)
  }
}
const snake = (s) => s.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase())
function codexHookArgs() {
  const out = []
  for (let i = 0; i < args.length; i++) {
    const m = args[i] === '-c' ? /^hooks\.(\w+)=/.exec(args[i + 1] ?? '') : null
    if (m)
      out.push({
        native: m[1],
        key: `/<session-flags>/config.toml:${snake(m[1])}:0:0`,
        command: /command='([^']*)'/.exec(args[i + 1])?.[1] ?? '',
      })
  }
  return out
}
function codexRunHook(native, payload) {
  const h = codexHookArgs().find((x) => x.native === native)
  if (!h || !h.command || !codexTrusted.has(h.key)) return null
  const r = spawnSync(h.command, { shell: true, encoding: 'utf8', timeout: 15000, input: JSON.stringify(payload) })
  try {
    return JSON.parse(r.stdout || 'null')
  } catch {
    return null
  }
}
/** Codex 的 Stop 钩子循环：拦住时像真的 Codex 一样发一条 hookPrompt 条目，按 reason 接着回一句，再问到放行为止 */
function codexHookLoop(reply) {
  let last = reply
  for (let n = 0; n < 5; n++) {
    const o = codexRunHook('Stop', {
      hook_event_name: 'Stop',
      stop_hook_active: n > 0,
      last_assistant_message: 'FAKE_TEXT',
    })
    const reason = o?.decision === 'block' ? String(o.reason ?? '') : null
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        process.env.FAKE_CLI_LOG + '.hook',
        JSON.stringify({ active: n > 0, block: reason !== null, reason }) + '\n',
      )
    if (reason === null) return last
    note('item/completed', { item: { id: `hp${n}`, type: 'hookPrompt', fragments: [{ text: reason }] } })
    input = reason
    last = turnReply()
    note('item/started', { item: { id: `ah${n}`, type: 'agentMessage', text: '' } })
    note('item/completed', { item: { id: `ah${n}`, type: 'agentMessage', text: last } })
  }
  return last
}
/** 改文件的几步（./edits.mjs）要的：这家 CLI 的钩子、面板工具；emit 是把工具调用报出去 */
const editAgent = (emit) => ({
  kind,
  hook: kind === 'codex' ? codexRunHook : claudeRunHook,
  panel: panelCall,
  emit,
})
/** 面板推来的收尾提醒（server/tasks/drive.ts 的 nudgeWrapUp）里点名的子对话 */
const WRAP_NUDGE = /【面板】这些子对话已经请你收尾/
const nudgeIds = (text) =>
  WRAP_NUDGE.test(text) ? [...text.matchAll(/finish_child（id ([^）\s]+)）/g)].map((m) => m[1]) : []
/** 新一轮开始：上一轮处理过的收尾请求、插话计数都不能带到这一轮（同一子对话可以再次请收尾） */
function startTurn(text) {
  input = text
  tookWrap.clear()
  steerCount = 0
}
/**
 * 收到插话：记下来给用例检查，并像真的 CLI 一样马上处理里面的【收尾请求】。
 * 父对话正忙时子对话的 submit_merge 是以插话进来的（server/tasks/index.ts 的 noteParent → steerTask）：
 * 以前只 push 不处理，父对话那一轮跑完后也不会调用 finish_child，子对话一直停在「已请父对话收尾」，
 * e2e 就停在这一步等到超时（CI 上 10 个分片并行时父对话正好在跑，必现）。
 */
async function takeSteer(text) {
  steered.push(text)
  // 等到插话的那一刻就记下来：这一轮随后会被收口停掉，循环结束之后的记录来不及写（用例会看不到）。
  // kid 是插话里带的子对话 id，用例据此确认记的是本次那一轮
  if (process.env.FAKE_CLI_LOG && input.includes('HOLD_STEER'))
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.hold',
      JSON.stringify({ kind, held: true, kid: wrapRequestIds(text)[0] ?? '', at: Date.now() }) + '\n',
    )
  const skipped = skipWrapOnce(wrapRequestIds(text))
  for (const id of skipped ? [] : wrapRequestIds(text)) {
    if (tookWrap.has(id)) continue
    tookWrap.add(id)
    const got = await panelCall('finish_child', { id })
    // 失败时不留标记：本轮 input 里同一个收尾请求还有第二次机会（finish_child 会因「子对话又开始执行了」
    // 这类原因被拒，插话先到、input 后到时正好靠这次重试合上）
    if (got?.isError) tookWrap.delete(id)
    // via 标出这个请求是从哪条路来的：插话（父对话正忙）还是本轮 input。
    // 回归用例要断言“确实是插话那条路办的”，否则父对话那一轮先结束时用例会假通过。
    // at 记落盘时刻：用例失败时据此判断是「请求根本没走插话」还是「记录还没写到」
    // FAKE_FINISH_LOG_DELAY_MS（默认 0）：对照实验用，把落盘拖后以放大「服务端已置位 resolved、记录还没写」的窗口，
    // 用来验证用例等的到底是这条记录本身
    const finishDelayMs = Number(process.env.FAKE_FINISH_LOG_DELAY_MS) || 0
    if (finishDelayMs > 0) await new Promise((r) => setTimeout(r, finishDelayMs))
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        process.env.FAKE_CLI_LOG + '.finish',
        JSON.stringify({ kind, id, via: 'steer', got, at: Date.now() }) + '\n',
      )
  }
  // 用户点名收尾的子对话（FINISH_CHILD:id）以插话进来时同样马上办：父对话正在处理子对话的上报时，
  // 用户这条消息会插进这一轮，只认本轮 input 的话 finish_child 永远不会被调用（CI 上父对话正好在跑时偶发超时）
  const forced = /FINISH_CHILD:(\S+)/.exec(text)?.[1]
  if (forced) {
    const got = await panelCall('finish_child', { id: forced })
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        process.env.FAKE_CLI_LOG + '.finish',
        JSON.stringify({ kind, id: forced, via: 'marker', got }) + '\n',
      )
  }
  // 收尾请求办完（finish_child 返回、.finish 记下）才算等到：收到就放掉的话，HOLD_STEER 那一轮
  // 最多 1 秒后就结束、进程退出，finish_child 还在合并，.finish 那行来不及写，用例在「以插话交给父对话」那步偶发失败
  if (wrapRequestIds(text).length) steerCount++
}
let interrupted = false
// 压缩、审查、分叉（Codex 的 thread/compact/start、review/start、thread/fork）
let appOp = ''
let appFork = null
let reviewTarget = null
if (args[0] === 'app-server') {
  const { createInterface } = await import('node:readline')
  const rl = createInterface({ input: process.stdin })
  const reqs = rl[Symbol.asyncIterator]()
  for (;;) {
    const { value: line, done } = await reqs.next()
    if (done) break
    const req = JSON.parse(line)
    if (req.method === 'initialize') console.log(JSON.stringify({ id: req.id, result: { userAgent: 'fake' } }))
    if (req.method === 'windowsSandbox/readiness')
      console.log(JSON.stringify({ id: req.id, result: { status: 'ready' } }))
    if (req.method === 'windowsSandbox/setupStart') {
      console.log(JSON.stringify({ id: req.id, result: { started: true } }))
      console.log(JSON.stringify({ method: 'windowsSandbox/setupCompleted', params: { success: true } }))
    }
    if (req.method === 'thread/start' || req.method === 'thread/resume' || req.method === 'thread/fork') {
      appResume = req.params.threadId ?? ''
      appThread = req.method === 'thread/fork' ? `fork-${randomUUID()}` : appResume || randomUUID()
      appCwd = req.params.cwd ?? process.cwd()
      appMoved = codexThreadMoved(appResume, appCwd)
      if (req.method === 'thread/fork') appFork = { from: appResume, lastTurnId: req.params.lastTurnId ?? null }
      developer = req.params.developerInstructions ?? ''
      policy = { approval: req.params.approvalPolicy, sandbox: req.params.sandbox }
      console.log(JSON.stringify({ id: req.id, result: { thread: { id: appThread } } }))
    }
    if (req.method === 'account/read') {
      console.log(
        JSON.stringify({
          id: req.id,
          result: { account: { type: 'chatgpt', email: 'fake@example.com' }, requiresOpenaiAuth: true },
        }),
      )
    }
    if (req.method === 'config/read') console.log(JSON.stringify({ id: req.id, result: { config: {} } }))
    if (req.method === 'hooks/list') {
      const hooks = codexHookArgs().map((h) => ({
        key: h.key,
        eventName: h.native,
        command: h.command,
        source: 'sessionFlags',
        currentHash: `sha256:fake-${h.native}`,
        trustStatus: codexTrusted.has(h.key) ? 'trusted' : 'untrusted',
      }))
      console.log(JSON.stringify({ id: req.id, result: { data: [{ cwd: req.params.cwds?.[0] ?? '', hooks }] } }))
    }
    if (req.method === 'config/batchWrite') {
      for (const e of req.params.edits ?? []) {
        if (process.env.FAKE_CLI_LOG)
          appendFileSync(
            process.env.FAKE_CLI_LOG + '.trust',
            JSON.stringify({ keyPath: e.keyPath, value: e.value }) + '\n',
          )
      }
      console.log(JSON.stringify({ id: req.id, result: { status: 'ok' } }))
    }
    if (req.method === 'account/rateLimits/read') {
      const w = (usedPercent, windowDurationMins) => ({ usedPercent, windowDurationMins, resetsAt: 2000000000 })
      console.log(
        JSON.stringify({
          id: req.id,
          result: { rateLimits: { primary: w(42, 300), secondary: w(7, 10080), planType: 'plus' } },
        }),
      )
    }
    if (req.method === 'skills/list') {
      const skill = {
        name: 'fake-skill',
        description: '测试用的技能',
        path: '/skills/fake/SKILL.md',
        scope: 'user',
        enabled: true,
      }
      console.log(JSON.stringify({ id: req.id, result: { data: [{ cwd: '', skills: [skill], errors: [] }] } }))
    }
    if (req.method === 'thread/compact/start' || req.method === 'review/start') {
      appOp = req.method === 'review/start' ? 'review' : 'compact'
      reviewTarget = req.params.target ?? null
      console.log(JSON.stringify({ id: req.id, result: { turn: { id: 't1', status: 'inProgress' } } }))
      input = appOp
      break
    }
    if (req.method === 'turn/start') {
      console.log(JSON.stringify({ id: req.id, result: { turn: { id: 't1', status: 'inProgress' } } }))
      startTurn(codexTurnInput(req.params.input.map((x) => x.text).join('')))
      // 执行中继续读：插话、中断
      ;(async () => {
        for (;;) {
          const { value, done } = await reqs.next()
          if (done) return
          const m = JSON.parse(value)
          if (m.method === 'turn/steer') {
            void takeSteer(m.params.input.map((x) => x.text).join('')).catch(() => {})
            console.log(JSON.stringify({ id: m.id, result: { turnId: 't1' } }))
          } else if (m.method === 'turn/interrupt') {
            interrupted = true
            console.log(JSON.stringify({ id: m.id, result: {} }))
          } else if (!m.method && codexAsks.has(m.id)) codexAsks.get(m.id)(m.result)
        }
      })()
      break
    }
    if (req.method === 'model/list') {
      const effort = (e) => ({ reasoningEffort: e, description: e })
      const data = [
        {
          id: 'fake-pro',
          model: 'fake-pro',
          displayName: 'Fake Pro',
          description: '最强',
          hidden: false,
          isDefault: true,
          supportedReasoningEfforts: ['low', 'high', 'ultra'].map(effort),
          // 能开快速模式（账号登录时 Codex 这样报）
          serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }],
        },
        {
          id: 'fake-mini',
          model: 'fake-mini',
          displayName: 'Fake Mini',
          description: '最快',
          hidden: false,
          supportedReasoningEfforts: ['low'].map(effort),
        },
        { id: 'fake-hidden', model: 'fake-hidden', displayName: 'Hidden', hidden: true, supportedReasoningEfforts: [] },
      ]
      console.log(JSON.stringify({ id: req.id, result: { data, nextCursor: null } }))
    }
  }
  if (!input) process.exit(0)
}
// Command Code 的 --experimental --rpc：常驻 JSON-RPC，一轮执行中还能 turn/steer。
// 收到 turn/start 后沿用下面一次性的输出逻辑；事件包成 {type:"event"}，最后发 turn/completed。
let rpcMode = false
let rpcSession = ''
let rpcSeq = 0
let rpcExit
// 面板保活：一轮结束后面板可能直接在同一进程里发下一次 turn/start（不重启动进程）。
// 真 CLI 支持这样，假的也按同样方式等下一轮
let rpcTurns = 0
/** 有下一轮 turn/start 时醒过来（没有就等 rpcTurnWait） */
let rpcTurnArrived = false
let rpcTurnWait = null
const waitRpcTurn = () =>
  new Promise((resolve) => {
    if (rpcTurnArrived) {
      rpcTurnArrived = false
      return resolve()
    }
    rpcTurnWait = resolve
  })
if (args.includes('--rpc')) {
  rpcMode = true
  const ri = args.indexOf('--resume')
  rpcSession = ri >= 0 && !args.includes('--fork-session') ? args[ri + 1] : randomUUID()
  const { createInterface } = await import('node:readline')
  const reqs = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  let started = false
  let exited
  rpcExit = new Promise((r) => (exited = r))
  ;(async () => {
    for (;;) {
      const { value, done } = await reqs.next()
      if (done) return exited()
      const m = JSON.parse(value)
      if (m.method === 'initialize')
        say({
          jsonrpc: '2.0',
          id: m.id,
          result: {
            protocolVersion: 1,
            session: { id: rpcSession, model: 'cmd-fake', effort: 'low', permissionMode: 'accept-edits', turn: null },
          },
        })
      else if (m.method === 'turn/start') {
        startTurn(typeof m.params?.input === 'string' ? m.params.input : '')
        say({ jsonrpc: '2.0', id: m.id, result: { turnId: 'turn_1' } })
        say({ jsonrpc: '2.0', method: 'turn/started', params: { seq: ++rpcSeq, turnId: 'turn_1' } })
        started = true
        rpcTurns++
        // 第一轮是启动这一轮（while (!started) 在等它），不是在等「下一轮」
        if (rpcTurns > 1) {
          if (rpcTurnWait) {
            const wake = rpcTurnWait
            rpcTurnWait = null
            wake()
          } else rpcTurnArrived = true
        }
      } else if (m.method === 'turn/steer') {
        void takeSteer(String(m.params?.input ?? '')).catch(() => {})
        say({ jsonrpc: '2.0', id: m.id, result: { turnId: 'turn_1', queued: steered.length } })
      } else if (m.method === 'turn/interrupt') {
        interrupted = true
        say({ jsonrpc: '2.0', id: m.id, result: {} })
      } else if (m.method === 'session/exit') {
        say({ jsonrpc: '2.0', id: m.id, result: {} })
        return exited()
      }
    }
  })()
  while (!started) await new Promise((r) => setTimeout(r, 10))
}
// Pi 的 --list-models（面板带着 --offline 调）：一个提供方一行
if (args.includes('--list-models') && args.includes('--offline')) {
  console.log(
    [
      'provider   model           context  max-out  thinking  images',
      'anthropic  claude-fake     200K     64K      yes       yes',
      'ollama     qwen-fake:7b    128K     16.4K    no        no',
    ].join('\n'),
  )
  process.exit(0)
}
// Command Code 的 --list-models
if (args.includes('--list-models')) {
  // 和真的一样，providers.json 里自己接的接口（BYOK）也列出来，分组名带「(BYOK)」
  let byok = ''
  try {
    const file = path.join(process.env.HOME || homedir(), '.commandcode', 'providers.json')
    for (const [id, p] of Object.entries(JSON.parse(readFileSync(file, 'utf8')).provider ?? {}))
      byok += `\n${p.name || id} (BYOK)\n\n${Object.keys(p.models ?? {})
        .map((m) => `${id}/${m}               byok model`)
        .join('\n')}\n`
  } catch {
    // 不是合法的 JSON：按没有处理
  }
  console.log(
    'Available models  ·  3 models\n\nOpen Source\n\nfake/flash               fast model (default)\nfake/pro                 strong model\n\nOpenAI\n\ngpt-fake                 openai model\n' +
      byok +
      '\nPass the full id, or just the short name after the last "/":\ncmd --model fake/pro',
  )
  process.exit(0)
}

// 续接参数：Pi 用 --session，其他 CLI 用 --resume（Codex 走 thread 参数）
const resumeIdx = args.indexOf(kind === 'pi' ? '--session' : '--resume')
const session =
  kind === 'codex'
    ? appThread
    : rpcSession || (resumeIdx >= 0 && !args.includes('--fork-session') ? args[resumeIdx + 1] : randomUUID())

// Pi 的 RPC 模式：先回 get_state（RPC 没有会话头），等 prompt 到了再往下走
let piRpcExit
// 面板发的是 compact（压缩）而不是 prompt 时记下来：下面按压缩回事件
let piCompact
// 「长命令挡住插话」的场景：真的 Pi 收到 abort 会先停下这一轮（agent_settled）再回 abort；之后的 prompt 是新的一句
let piSleepAbort
let piNextPrompt
// 分叉到某一轮之前（RPC 的 fork）：记下截在哪条用户消息，测试检查
let piForkAt
if (piRpc && panelExt()) {
  // 真的 Pi 加载桥接扩展时就握手、列一次面板工具（面板据此记会话栏的 MCP 工具占用）：这里照做，结果不用
  const url = panelMcpUrl()
  const post = (id, method) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: {} }),
    })
  await post(1, 'initialize')
    .then(() => post(2, 'tools/list'))
    .catch(() => {})
}
if (piRpc) {
  // 每个会话的用户消息 entryId 存在一个文件里（跨进程续接时还在），get_fork_messages 按它回
  const histFile = `${process.env.FAKE_CLI_LOG ?? path.join(tmpdir(), 'fake-pi')}.pi-sessions.json`
  const hist = () => (existsSync(histFile) ? JSON.parse(readFileSync(histFile, 'utf8')) : {})
  const saveHist = (h) => writeFileSync(histFile, JSON.stringify(h))
  let piSession = session
  let added = false
  const rl = (await import('node:readline')).createInterface({ input: process.stdin })
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  let onPrompt
  let answered = false
  piRpcExit = new Promise((r) => rl.on('close', r))
  rl.on('line', (l) => {
    const m = JSON.parse(l)
    if (m.type === 'get_state') {
      say({ type: 'response', command: 'get_state', id: m.id, success: true, data: { sessionId: piSession } })
    } else if (m.type === 'get_commands') {
      // 「/」菜单问插件命令（ADR 0050）：假的 Pi 没装插件，回空列表
      say({ type: 'response', command: 'get_commands', id: m.id, success: true, data: { commands: [] } })
    } else if (m.type === 'get_fork_messages') {
      const h = hist()
      // 这一轮的 prompt 收到后第一次查：把它记成一条新的用户消息
      if (answered && !added && !piCompact) {
        added = true
        h[piSession] = [...(h[piSession] ?? []), `u-${randomUUID().slice(0, 8)}`]
        saveHist(h)
      }
      const messages = (h[piSession] ?? []).map((entryId) => ({ entryId, text: '' }))
      say({ type: 'response', command: 'get_fork_messages', id: m.id, success: true, data: { messages } })
    } else if (m.type === 'fork') {
      const h = hist()
      const list = h[piSession] ?? []
      const at = list.indexOf(m.entryId)
      if (at < 0) {
        say({ type: 'response', command: 'fork', id: m.id, success: false, error: `Entry ${m.entryId} not found` })
        return
      }
      piForkAt = m.entryId
      piSession = randomUUID()
      h[piSession] = list.slice(0, at)
      saveHist(h)
      say({ type: 'response', command: 'fork', id: m.id, success: true, data: { text: '', cancelled: false } })
    } else if (m.type === 'prompt') {
      startTurn(String(m.message ?? ''))
      say({ type: 'response', command: 'prompt', id: m.id, success: true, data: { disposition: 'started' } })
      if (answered) piNextPrompt?.(input)
      if (!answered) {
        answered = true
        onPrompt?.()
      }
    } else if (m.type === 'steer') {
      void takeSteer(String(m.message ?? '')).catch(() => {})
      say({ type: 'response', command: 'steer', id: m.id, success: true, data: { disposition: 'queued' } })
    } else if (m.type === 'clear_queue') {
      // 收回还没取走的插话
      const steering = steered.splice(0)
      say({ type: 'response', command: 'clear_queue', id: m.id, success: true, data: { steering, followUp: [] } })
    } else if (m.type === 'abort' && input.includes('FAKE_PI_SLEEP')) {
      piSleepAbort?.(m.id)
    } else if (m.type === 'abort') {
      interrupted = true
      say({ type: 'response', command: 'abort', id: m.id, success: true })
    } else if (m.type === 'get_session_stats') {
      // 一轮结束后面板查一次准确的上下文占用
      say({
        type: 'response',
        command: 'get_session_stats',
        id: m.id,
        success: true,
        data: { sessionId: session, contextUsage: { tokens: 4321, contextWindow: 200000, percent: 2 } },
      })
    } else if (m.type === 'compact' && !answered) {
      answered = true
      piCompact = m.id
      onPrompt?.()
    }
  })
  await new Promise((r) => (onPrompt = r))
}

// 面板保活（对话页开着时一轮结束不关进程）：第一轮交完 result 后置上，之后的 user 消息各算一轮。
// 后面的轮次只回一句话就交 result，不重放第一轮那套读文件、写文件的动作（界面检查只要这一轮能正常结束）；EDITS 清单照做
let claudeTurnDone = false
async function claudeNextTurn(text) {
  startTurn(text)
  await presetScript()
  if (text.includes('REJECT_HISTORY')) return rejectHistory()
  await askReview(text, panelCall)
  await toolRowsTry()
  await claudeAskCmds()
  await editScript(text, session, editAgent(out))
  const say = turnReply()
  out({
    type: 'assistant',
    uuid: `u-${session}-next-${text.length}`,
    message: { id: `mn${text.length}`, content: [{ type: 'text', text: say }] },
  })
  // 先把意见列出来再问，和真的一样：用户要对着上面的内容选
  const ask = askQuestions(text)
  if (ask && args.includes('--permission-prompt-tool')) await claudeAsk(ask)
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: say,
    session_id: session,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 30, cache_read_input_tokens: 25000, cache_creation_input_tokens: 500, output_tokens: 120 },
  })
}
/** 用提问工具问用户，等到面板回了答案再往下走 */
async function claudeAsk(input) {
  const id = randomUUID()
  out({
    type: 'control_request',
    request_id: id,
    request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input },
  })
  for (;;) {
    const m = await globalThis.nextLine()
    if (m.type === 'control_response' && m.response.request_id === id) return m.response.response
  }
}
/** ASK_FILE(<文件>)：这一轮要问文件里那几个问题；回答已经带在要求里的（按选择重做）不再问，和真的 Agent 一样 */
const askFileOf = () => (input.includes('现在按我的选择重做') ? '' : /ASK_FILE\(([^)]+)\)/.exec(input)?.[1])
/**
 * ASK_CMD(["命令", …])：和 Codex 那边同一个写法，照真的 Claude Code 先报工具行、带着它的编号逐条请求权限，答完补上结果，回答记进 .ask。
 * 拒绝的说明里给了 request_override（用户拒绝过、后来又发过话），这一句里又写着「可以跑了」时，像真的 Agent 那样请用户放行，同意了重试一次
 */
async function claudeAskCmds() {
  const cmds = /ASK_CMD\((\[.*?\])\)/.exec(input)?.[1]
  if (!cmds || !streamIn) return
  const got = []
  const run = async (command) => {
    const id = `ask-${randomUUID()}`
    const use = { type: 'tool_use', id, name: 'Bash', input: { command } }
    out({ type: 'assistant', message: { id: `m-${id}`, content: [use] } })
    const request = { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, tool_use_id: id }
    out({ type: 'control_request', request_id: id, request })
    let r
    while (!r) {
      const m = await globalThis.nextLine()
      if (m.type === 'control_response' && m.response.request_id === id) r = m.response.response
    }
    const ok = r.behavior === 'allow'
    const res = { type: 'tool_result', tool_use_id: id, content: ok ? '' : r.message, is_error: !ok }
    out({ type: 'user', message: { role: 'user', content: [res] } })
    got.push({ command, behavior: r.behavior, message: r.message })
    return r
  }
  for (const command of JSON.parse(cmds)) {
    const r = await run(command)
    if (!r.message?.includes('gate 填 "denied-before"') || !input.includes('可以跑了')) continue
    // 等用户点放行卡时这次调用还在跑：照真的先报工具行，面板才知道是在等工具，不会当成「没有响应」
    const params = { gate: 'denied-before', reason: '用户说：可以跑了' }
    const id = `ovr-${randomUUID()}`
    const use = { type: 'tool_use', id, name: 'mcp__panel__request_override', input: params }
    out({ type: 'assistant', message: { id: `m-${id}`, content: [use] } })
    const o = await panelCall('request_override', params)
    const res = { type: 'tool_result', tool_use_id: id, content: o?.content?.[0]?.text ?? '', is_error: !!o?.isError }
    out({ type: 'user', message: { role: 'user', content: [res] } })
    if (o?.content?.[0]?.text?.includes('用户同意了')) await run(command)
  }
  if (process.env.FAKE_CLI_LOG) appendFileSync(process.env.FAKE_CLI_LOG + '.ask', JSON.stringify(got) + '\n')
}
/** REJECT_HISTORY：接口不认会话里留着的历史（换过模型），第一次请求就拒，什么都没做。只在旧会话里报，开了新会话就照常完成 */
const rejectHistory = () => badRequest('messages.3.content.0: thinking blocks cannot be modified')
const badRequest = (why) =>
  out({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: `API Error: 400 ${why}`,
    session_id: session,
    usage: {},
    total_cost_usd: 0,
  })
// Claude Code 用 --input-format stream-json 时，stdin 一行一个 JSON：第一行是任务描述，之后是面板回的 control_response
const streamIn = kind === 'claude' && args.includes('--input-format')
const lines = []
let wake
if (streamIn) {
  const rl = (await import('node:readline')).createInterface({ input: process.stdin })
  let started = false
  rl.on('line', (l) => {
    const m = JSON.parse(l)
    // 第一条是任务描述；之后的 user 消息是插话，control_request 的 interrupt 是中断
    // 这一轮已经交了 result、面板留着进程（保活）：再来的 user 消息是下一轮，不是插话
    if (started && m.type === 'user' && claudeTurnDone)
      return void claudeNextTurn(String(m.message?.content ?? '')).catch(() => {})
    if (started && m.type === 'user') return void takeSteer(String(m.message?.content ?? '')).catch(() => {})
    if (m.type === 'control_request' && m.request?.subtype === 'interrupt') return void (interrupted = true)
    // 开会话前的设置（快速模式 apply_flag_settings）：照真实 Claude Code 回成功，记进调用日志（flagSettings）供测试查，不算任务描述
    if (m.type === 'control_request' && m.request?.subtype === 'apply_flag_settings') {
      globalThis.flagSettings = m.request.settings ?? {}
      return void process.stdout.write(
        JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } }) + '\n',
      )
    }
    // 面板每轮结束要一次上下文细分：照真实 Claude Code（2.1.3xx）回一份同样形状的
    if (m.type === 'control_request' && m.request?.subtype === 'get_context_usage')
      return void process.stdout.write(
        JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: m.request_id,
            response: {
              categories: [
                { id: 'system_prompt', name: 'System prompt', tokens: 2000, kind: 'used' },
                { id: 'system_tools', name: 'System tools', tokens: 9000, kind: 'used' },
                { id: 'messages', name: 'Messages', tokens: 4000, kind: 'used' },
                { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
                { id: 'free_space', name: 'Free space', tokens: 152000, kind: 'free' },
              ],
              totalTokens: 15000,
              maxTokens: 200000,
              memoryFiles: [],
              mcpTools: [],
              agents: [],
            },
          },
        }) + '\n',
      )
    started = true
    lines.push(m)
    wake?.()
  })
  const next = async () => {
    while (!lines.length) await new Promise((r) => (wake = r))
    return lines.shift()
  }
  globalThis.nextLine = next
  const first = await next()
  input = typeof first.message.content === 'string' ? first.message.content : ''
} else if (kind !== 'codex' && !rpcMode && !piRpc) for await (const chunk of process.stdin) input += chunk
// 面板自动起标题（server/tasks/title.ts）：不记进调用日志，免得打乱各个测试数的调用次数；
// 用户消息里的 FAIL、SLOW 这些标记也不能生效，回复改成按用户消息的第一行起的标题
const titleFor = oneshot.titleFor(input)
if (titleFor !== null) {
  if (process.env.FAKE_CLI_LOG) appendFileSync(process.env.FAKE_CLI_LOG + '.title', JSON.stringify({ kind }) + '\n')
  input = ''
}
// FAKE_STARTUP_DELAY_MS / FAKE_STARTUP_DELAY_MATCH（默认关）：对照实验用，写调用日志（也就是 start 时间戳）之前先拖一阵，
// 模拟 CI 高负载下 node 进程还没起来的窗口。陪 MATCH 可以只拖慢某一类节点（例如「节点：文档」），
// 用来验证 02-workflow 的并发断言测的是调度窗口还是进程窗口（见项目教训 lmvnpbhxfu1yg 的对照组做法）。
// 只对一次性执行生效：codex app-server 等模式这时候 input 还没读到，空串会拖慢所有调用
const startupDelayMs = Number(process.env.FAKE_STARTUP_DELAY_MS) || 0
if (startupDelayMs > 0 && input && input.includes(process.env.FAKE_STARTUP_DELAY_MATCH ?? ''))
  await new Promise((r) => setTimeout(r, startupDelayMs))
if (process.env.FAKE_CLI_LOG && titleFor === null) {
  const log = process.env.FAKE_CLI_LOG
  const extra =
    kind === 'codex'
      ? { resume: appResume, developer, ...policy, op: appOp, fork: appFork, reviewTarget }
      : kind === 'pi'
        ? { op: piCompact ? 'compact' : undefined, forkAt: piForkAt }
        : { compactPct: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE }
  // 用 API 时交给 CLI 的环境变量：测试检查接口地址和密钥传进来了
  const apiEnv = {
    anthropic: [process.env.ANTHROPIC_BASE_URL, process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN],
    agentpanel: process.env.AGENT_PANEL_API_KEY,
  }
  // system：--append-system-prompt-file 指向的角色说明全文。文件在这一轮跑完后就被面板删掉，测试事后只能读这里
  appendFileSync(
    log,
    JSON.stringify({
      kind,
      args,
      system: systemText || undefined,
      cwd: process.cwd(),
      input,
      ...extra,
      apiEnv,
      flagSettings: globalThis.flagSettings,
      pid: process.pid,
      start: Date.now(),
    }) + '\n',
  )
  // 结束时间单独记一个文件，用来检查并行节点是否真的同时运行
  process.on('exit', () => appendFileSync(`${log}.end`, JSON.stringify({ pid: process.pid, end: Date.now() }) + '\n'))
  // 像真的 CLI 一样收到 SIGTERM 就退出：面板停止对话树时直接结束进程（keepalive.ts 的 stopTree），
  // 不加这个的话默认处理不触发 exit 事件，进程确实结束了，结束时间却记不下来
  process.on('SIGTERM', () => process.exit(143))
}

// FAKE_REPLAY：按录下的 Claude Code 输出一轮一轮回放（见 scripts/fake-cli/replay.mjs），不走下面手写的固定输出。
// 服务的环境变量启动后改不了：e2e 用例在 <FAKE_CLI_LOG>.replay-src 里写录像路径，只让那一段用例回放
const replaySrc = `${process.env.FAKE_CLI_LOG}.replay-src`
const replayFile =
  process.env.FAKE_REPLAY ||
  (process.env.FAKE_CLI_LOG && existsSync(replaySrc) ? readFileSync(replaySrc, 'utf8').trim() : '')
if (replayFile && kind === 'claude' && titleFor === null) {
  const { replayTurn } = await import('./replay.mjs')
  await replayTurn({
    file: replayFile,
    state: `${process.env.FAKE_CLI_LOG ?? path.join(tmpdir(), 'fake-cli')}.replay`,
    write: (line) => process.stdout.write(line + '\n'),
    speed: Number(process.env.FAKE_REPLAY_SPEED) || 10,
  })
  process.exit(0)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// 模拟一次调用要花的时间：默认和真实 CLI 一样有一点延迟，e2e 通过环境变量压到最小。
// 只有专门验证时序的用例（插话、停止、执行中发消息）才需要慢回合持续得久一点
const envMs = (name, def) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v >= 0 ? v : def
}
const TURN_MS = envMs('FAKE_TURN_MS', 150)
const SLOW_ROUND_MS = envMs('FAKE_SLOW_ROUND_MS', 250)
const SLOW_ROUNDS = envMs('FAKE_SLOW_ROUNDS', 40)
// SLOW_LONG 跑三倍久：要在多个对话「同时在跑」的窗口里断言时，CI 上逐个拉起会花掉好几秒，
// 10 秒的 SLOW 可能第一个跑完了最后一个还没起来，窗口就没了
const slowRounds = (text) => (text.includes('SLOW_LONG') ? SLOW_ROUNDS * 3 : SLOW_ROUNDS)
// 要改文件时才开独立分支：任务里有 BEGIN_EDIT、面板也给了 begin_edit 时，像真的 Agent 一样改文件前先调用；
// 开好后这一轮不再改文件（下面的 COMMIT 跳过），由面板在新目录里开新会话接着做
/** 调用面板自己的工具（panel MCP）：地址从 CLI 参数里的 MCP 配置取，参数里没有时读这一轮写的配置文件 */
async function panelCall(name, params) {
  const cfg = args.find((a) => a.startsWith('{"mcpServers"'))
  const servers = cfg ? JSON.parse(cfg).mcpServers : {}
  const fromArgs =
    servers[
      Object.keys(servers)
        .filter((k) => /^(agent-)?panel/.test(k))
        .at(-1)
    ]?.url ??
    args
      .map((a) => a.match(/^mcp_servers\.((?:agent-)?panel[\w-]*)\.url="(.*)"$/)?.[2])
      .filter(Boolean)
      .at(-1)
  // Command Code、自定义 CLI 把 MCP 写进工作目录的配置文件（.mcp.json / .custom/settings.json），
  // 命令行参数里没有地址：和真 CLI 一样从那里读，不然带面板工具的对话看起来像没有工具。
  // 注意这会让这些 CLI 的用例从「面板工具直接报错」变成真的调工具（测试定义跟着真实行为走）
  let fromFile
  if (!fromArgs) {
    try {
      fromFile = panelMcpUrl()
    } catch {
      // 配置文件不在：按没配处理
    }
  }
  const url = fromArgs ?? fromFile
  // 没有面板 MCP（子任务、评审这类没有面板工具的角色）：像没这个工具一样报错，不要让整个进程崩掉
  if (!url) {
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        `${process.env.FAKE_CLI_LOG}.panel`,
        JSON.stringify({ kind, name, isError: true, text: '没找到面板 MCP 地址' }) + '\n',
      )
    return { isError: true, content: [{ type: 'text', text: '这个角色没有面板工具' }] }
  }
  const rpc = (id, method, params) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }).then(async (r) => {
      const text = await r.text()
      const data = text.split('\n').filter((l) => l.startsWith('data:'))
      return JSON.parse(data.length ? data[data.length - 1].slice(5).trim() : text)
    })
  await rpc(1, 'initialize', {})
  const res = await rpc(2, 'tools/call', { name, arguments: params })
  // 调用结果记一份：用例里“面板工具没生效”时能看出是没地址、没这个工具还是参数不对
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      `${process.env.FAKE_CLI_LOG}.panel`,
      JSON.stringify({
        kind,
        name,
        isError: res.result?.isError ?? !!res.error,
        text: res.result?.content?.[0]?.text ?? res.error,
      }) + '\n',
    )
  return res.result
}
/**
 * 调插件的 MCP 工具（插件确认卡、「本对话不再询问」的实测用）：任务里有 PLUGIN_TRY:<一行 JSON 数组>，每项 {tool, args}，
 * 在命令行 MCP 配置里逐个服务找列出这个工具的那个去调，结果记进 .plugin
 */
async function pluginTry(list) {
  // 面板和每个插件各给一份 --mcp-config，都要看
  const urls = args
    .filter((a) => a.startsWith('{"mcpServers"'))
    .flatMap((a) => Object.values(JSON.parse(a).mcpServers))
    .map((s) => s.url)
    .filter(Boolean)
  const rpc = (url, id, method, params) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }).then(async (r) => {
      const text = await r.text()
      const data = text.split('\n').filter((l) => l.startsWith('data:'))
      return JSON.parse(data.length ? data[data.length - 1].slice(5).trim() : text)
    })
  // 服务名 → 地址：Claude Code 的工具名是 mcp__<服务名>__<工具名>，对话里的工具行和插件的工具卡片按它认
  const named = args
    .filter((a) => a.startsWith('{"mcpServers"'))
    .flatMap((a) => Object.entries(JSON.parse(a).mcpServers))
    .filter(([, s]) => s.url)
  for (const [i, c] of list.entries()) {
    let res = { error: `没有服务列出 ${c.tool}` }
    for (const url of urls) {
      await rpc(url, 1, 'initialize', {})
      const tools = (await rpc(url, 2, 'tools/list', {})).result?.tools ?? []
      if (!tools.some((x) => x.name === c.tool)) continue
      // 像真的 Claude Code 那样把这次调用写进输出：先出工具行（跑着时界面显示进度），结果回来再补 tool_result
      const server = named.find(([, s]) => s.url === url)?.[0] ?? 'plugin'
      const id = `ptry${i}`
      if (kind === 'claude')
        out({
          type: 'assistant',
          message: {
            id: `mp${i}`,
            content: [{ type: 'tool_use', id, name: `mcp__${server}__${c.tool}`, input: c.args }],
          },
        })
      res = (await rpc(url, 3, 'tools/call', { name: c.tool, arguments: c.args })).result
      if (kind === 'claude')
        out({
          type: 'user',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: id,
                content: res?.content?.[0]?.text ?? '',
                is_error: !!res?.isError,
              },
            ],
          },
        })
      break
    }
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        `${process.env.FAKE_CLI_LOG}.plugin`,
        JSON.stringify({ i, tool: c.tool, isError: !!res?.isError, text: res?.content?.[0]?.text ?? res?.error }) +
          '\n',
      )
  }
}
/**
 * 面板工具没调成的几种样子（连不上、没回应、被 CLI 拒掉）：真的出不了这些错，照两家 CLI 的写法把那几行报出来，不真的去调。
 * 任务里有 TOOL_ROWS:<一行 JSON 数组>，每项 {tool, output, failed}。这一轮收到的插话记进 .fault，用例据此确认 Agent 被告知了
 */
async function toolRowsTry() {
  const rows = /TOOL_ROWS:(\[.*\])/.exec(input)?.[1]
  if (!rows) return
  const before = steered.length
  for (const [i, r] of JSON.parse(rows).entries()) {
    const content = [{ type: 'text', text: r.output }]
    if (kind === 'codex')
      note('item/completed', {
        item: {
          id: `row${i}`,
          type: 'mcpToolCall',
          server: 'panel',
          tool: r.tool,
          arguments: {},
          // 真的 Codex：工具自己回的出错（isError）只有 status 是 failed，原因在 result 里
          status: r.failed ? 'failed' : 'completed',
          result: { content },
        },
      })
    else {
      const id = `row${i}`
      const use = { type: 'tool_use', id, name: `mcp__panel__${r.tool}`, input: {} }
      out({ type: 'assistant', message: { id: `mr${i}`, content: [use] } })
      const res = { type: 'tool_result', tool_use_id: id, content: r.output, is_error: !!r.failed }
      out({ type: 'user', message: { role: 'user', content: [res] } })
    }
  }
  // 面板看到失败才插话：等一会儿，和真的一样这一轮还在跑
  await new Promise((r) => setTimeout(r, 1500))
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(`${process.env.FAKE_CLI_LOG}.fault`, JSON.stringify({ kind, steered: steered.slice(before) }) + '\n')
}
// 交结论（ADR 0041 第 16 节）：面板只认 submit_verdict 工具，不看回复里的字。提示词点名要结论时像真的 Agent 那样调一次：
// 验收第 1 轮不通过、之后通过；条件分支有 BRANCHNO（没补 GATEFIXED）时不通过；子对话收尾前派的评审按 REVIEW_MARK 给。
// 补问（「你还没有用 submit_verdict」）也照这个规则交。NO_VERDICT 模拟漏调工具（补问也不交）
{
  const roleAll = [input, ...args, systemText].join('\n')
  const reviewer = roleAll.includes('你负责独立评审')
  const asked =
    input.includes('submit_verdict 工具交验收结论') ||
    input.includes('submit_verdict 工具交结论') ||
    input.includes('你还没有用 submit_verdict') ||
    reviewer
  if (asked && !input.includes('NO_VERDICT')) {
    const mark = [...roleAll.matchAll(/REVIEW_MARK:(pass|fail)/g)].at(-1)?.[1] ?? 'pass'
    const fail = reviewer
      ? mark === 'fail'
      : input.includes('submit_verdict 工具交验收结论')
        ? input.includes('第 1 轮验收')
        : input.includes('BRANCHNO') && !input.includes('GATEFIXED')
    await panelCall(
      'submit_verdict',
      askVerdict(roleAll) ?? {
        verdict: fail ? 'fail' : 'pass',
        blockers: fail ? [{ id: 'R1', text: 'child-done.txt 只写了一行，补上改了什么', must: true }] : [],
      },
    )
  }
}
// 子任务卡住（HELPER_FREEZE_ONCE 只出现在子任务的指令里）：一个字都不回，像网关把模型请求吞了、进程却活着。
// 面板停掉它、接回会话重试时提示里带「你上一次卡住了」，这次照常做完（用户 2026-11-03 报的子任务卡死）
if (input.includes('HELPER_FREEZE_ONCE') && input.includes('派出的子 Agent') && !input.includes('你上一次卡住了'))
  await new Promise(() => setInterval(() => {}, 60_000))
// 子任务交结果（ADR 0041 第 16 节）：面板只认 submit_result 工具。SUB_NO_SUMMARY 模拟说完一句就结束、没交，
// 面板补问（「你还没有用 submit_result」）后才交
if (
  (input.includes('submit_result 工具交结果') && !input.includes('SUB_NO_SUMMARY')) ||
  input.includes('你还没有用 submit_result')
)
  await panelCall('submit_result', { state: 'done', summary: '做完了。' })
// 用户点了「审查改动」：派一次评审（Claude Code 的在 claudeNextTurn 里派）
if (kind !== 'claude') await askReview(input, panelCall)
// 主 Agent 交决定（ADR 0041 第 16 节）：面板只认 dispatch 工具。对话的第一条要求起一次运行；评估节点时
// 节点说明里有 MAINREWORK 时第一次评估退回，有 MAINDELEGATE:<工作流 id> 时第一次评估委派给它，有分支时按 BRANCHNO 选。
// 补问（「你还没有用 dispatch」）也照这个规则交；NO_DISPATCH 模拟漏交
function dispatchFor(text) {
  const firstEval = text.includes('这是对它的第 1 次评估')
  if (text.includes('## 事件：这个对话的第一条要求')) return { action: 'run', input: '按需求执行' }
  if (!text.includes('## 事件：节点完成') && !text.includes('你还没有用 dispatch')) return null
  if (text.includes('MAINREWORK') && firstEval) return { action: 'rework', feedback: '补上错误处理' }
  const delegate = /MAINDELEGATE:(\S+)/.exec(text)?.[1]
  if (delegate && firstEval) return { action: 'delegate', workflow: delegate, input: '帮忙检查一遍' }
  if (text.includes('dispatch 里必须写 branch'))
    return { action: 'continue', branch: text.includes('BRANCHNO') ? 'fail' : 'pass', note: '注意兼容旧数据' }
  return { action: 'continue' }
}
{
  const d = input.includes('NO_DISPATCH') ? null : dispatchFor(input)
  if (d) await panelCall('dispatch', d)
}
/**
 * 每一轮各个 MCP 服务直接列出了哪些工具：日志旁边放了 .tools-on 才记（子任务、工作流节点的提示词是面板拼的，没法带标记），
 * 记进 .tools。用例据此比对「哪种对话拿到哪些工具」。只认用参数传 MCP 配置的 Claude Code
 */
async function noteMcpTools() {
  const log = process.env.FAKE_CLI_LOG
  if (kind !== 'claude' || !log || !existsSync(`${log}.tools-on`)) return
  const servers = {}
  let more = ''
  for (const a of args.filter((x) => x.startsWith('{"mcpServers"')))
    for (const [name, { url }] of Object.entries(JSON.parse(a).mcpServers)) {
      if (!url) continue
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
      const tools = (await res.json()).result?.tools ?? []
      servers[name] = tools.map((x) => x.name)
      more = tools.find((x) => x.name === 'more_tools')?.description ?? more
    }
  appendFileSync(`${log}.tools`, JSON.stringify({ input, resume: args.includes('--resume'), servers, more }) + '\n')
}
await noteMcpTools()
// 操控软件的动作（ADR 0011）：任务里有 APP_DO:<一行 JSON>、面板也给了 app_do 时，像真的 Agent 那样按用户的指令调一次。
// 只认用户这一条消息里的标记（附在后面的用法说明里也有 app_do 字样，所以要两个都在）
const appDo = /APP_DO:(\{.*\})/.exec(input)?.[1]
if (appDo && input.includes('app_do')) await panelCall('app_do', JSON.parse(appDo))
// 找文件、找代码（ADR 0081）：任务里有 FIND:<一行 JSON> 时调一次面板的 find，结果记进 .panel 日志
const findArgs = /FIND:(\{.*?\})(?:\s|$)/.exec(input)?.[1]
if (findArgs) await panelCall('find', JSON.parse(findArgs))
// Bug 子对话交诊断报告（ADR 0045）：任务里有 SUBMIT_DIAGNOSIS:<一行 JSON> 时交一份。
// 不看输入里有没有工具说明：续接的会话只重发变了的规则，工具说明头一轮给过就不再带（ADR 0027 / 0028）。
// 另有 UPDATE_BUG_CASE:<一行 JSON>：先记档案再交，和提示词要求的顺序一样
const bugCase = /UPDATE_BUG_CASE:(\{.*\})/.exec(input)?.[1]
if (bugCase) await panelCall('update_bug_case', JSON.parse(bugCase))
const diagnosis = /SUBMIT_DIAGNOSIS:(\{.*\})/.exec(input)?.[1]
if (diagnosis) await panelCall('submit_diagnosis', JSON.parse(diagnosis))
let beganEdit = false
// 换了目录续接的会话（appMoved）补在前面的是之前的原话：分支已经开过，不再调一次
if (input.includes('BEGIN_EDIT') && input.includes('begin_edit') && !appMoved) {
  const got = await panelCall('begin_edit', {})
  beganEdit = !got.isError
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(process.env.FAKE_CLI_LOG + '.edit', JSON.stringify({ kind, cwd: process.cwd(), got }) + '\n')
}
// 推送授权：任务里有 ASK_PUSH 时像真的 Agent 做完本地提交后那样调 ask_push（结果记在 .panel 里，用例看是否弹卡、是否直接返回）
if (input.includes('ASK_PUSH')) await panelCall('ask_push', { branch: 'dev', summary: '端到端测试的改动' })
// 子对话请父对话决定：任务里有 ASK_PARENT、面板给了 message_parent 时，带两个选项提问
if (input.includes('ASK_PARENT') && input.includes('message_parent') && !input.includes('用户的决定')) {
  await panelCall('message_parent', { text: '用 A 方案还是 B 方案？', question: true, options: ['A 方案', 'B 方案'] })
}
// 节点之间传话：任务里写了 SEND_MSG 给「目标」、面板也给了 send_message 时，像真的节点那样发一条
const sendTarget = /SEND_MSG 给「([^」]+)」/.exec(input)?.[1]
if (sendTarget && input.includes('send_message'))
  await panelCall('send_message', { to: sendTarget, text: '接口改名了，这边先按新名字写' })
// 执行计划：任务里有 PLAN_BG、面板给了 set_plan 时，列两步计划，第二步挂在后台命令上等结果
if (input.includes('PLAN_BG') && input.includes('set_plan')) {
  await panelCall('set_plan', {
    title: '后台等待',
    steps: [{ title: '改代码', status: 'done' }, { title: '跑测试' }],
  })
  await panelCall('run_background', { command: 'node -e "setTimeout(()=>{},300)"', name: '端到端测试', step: '2' })
}
// 计划故意留几项没做完（用户点「解决」时它们要一起收口）：6 步里只有前 2 步做完，还带一层子步骤。
// 续接会话时 input 里会带「之前的对话」，那里也会出现 PLAN_LEFT，不能再交一遍计划
if (input.includes('PLAN_LEFT') && input.includes('set_plan') && !input.includes('之前的对话')) {
  await panelCall('set_plan', {
    title: '解决时一起收口',
    steps: [
      { title: '改界面', status: 'done', children: [{ title: '改布局', status: 'done' }] },
      { title: '改文案', status: 'done' },
      { title: '补测试', status: 'running' },
      { title: '跑端到端', status: 'pending' },
      { title: '写文档', status: 'pending', children: [{ title: '写 README' }] },
      { title: '收尾', status: 'waiting' },
    ],
  })
}
// 计划做了一半就收尾（只回一句打算、不调工具）：面板要马上推它接着做；被推之后仍然原地不动，用来验证同一进度只推一次
if (
  input.includes('PLAN_STALL') &&
  input.includes('set_plan') &&
  !input.includes('之前的对话') &&
  !input.includes('你的计划才做了')
) {
  await panelCall('set_plan', {
    title: '做一半就停',
    steps: [
      { title: '改代码', status: 'done' },
      { title: '跑检查', status: 'running' },
      { title: '写文档', status: 'pending' },
    ],
  })
}
// 计划结束就是结束了：下一件事直接开新计划，不需要先写总结。
// 续接的会话只重发变了的段落（ADR 0027）：计划规则和没变的计划状态这一轮都不一定在，只按场景标记开新计划
if (input.includes('PLAN_NEXT')) await panelCall('set_plan', { title: '下一份计划', steps: [{ title: '继续改代码' }] })
// 共用目录的认领：CLAIM:<路径> 调 claim_files，结果记进 .claim，用例据此看是拿到了还是被谁占着
for (const [, p] of input.matchAll(/CLAIM:(\S+)/g)) {
  const got = await panelCall('claim_files', { paths: [p] })
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(process.env.FAKE_CLI_LOG + '.claim', JSON.stringify({ kind, path: p, got }) + '\n')
}
// 子对话自己跑项目测试步骤（ADR 0018 / 0020）：命令和项目里一条 scope 不是 parent 的步骤完全一致，
// 面板按命令认出是哪条步骤、记下 by='self' 的真实耗时。命令跑完后歇一会儿再往下走，
// 否则同一条指令后面的 SUBMIT_MERGE 会撞上「后台还有命令没跑完」被拒绝
if (input.includes('BG_TESTSTEP') && input.includes('run_background')) {
  await panelCall('run_background', { command: 'node -e "setTimeout(()=>{},300)"', name: '自测步骤' })
  await new Promise((r) => setTimeout(r, 900))
}
// 后台命令要跑一会儿：这一轮说完时它还在跑，界面靠任务上的 jobs 转圈。
// BG_SLOW 时跑得更久：测保活 / 回收这类用例要在它跑着的时候做别的操作，命令得比整段流程长
if (input.includes('BG_LONG') && input.includes('run_background'))
  await panelCall('run_background', {
    command: `node -e "setTimeout(()=>{},${input.includes('BG_SLOW') ? 30000 : 4000})"`,
    name: '慢测试',
  })
// 子任务起的后台命令：子任务的 input 里有「派出的子 Agent」（它没有对话提示词里的长命令说明，不按 run_background 字样判断）。
// 命令不点名 step（引擎记子任务自己的步骤 id），看的是运行区和推回的归属
if (input.includes('SUB_BG') && input.includes('派出的子 Agent'))
  await panelCall('run_background', { command: 'node -e "setTimeout(()=>{},4000)"', name: '子任务慢测试' })
// 派一个会起后台命令的子任务（SUB_BG 只出现在子任务的指令里）
if (input.includes('SPAWN_SUB_BG') && input.includes('spawn_agents'))
  await panelCall('spawn_agents', {
    tasks: [{ title: '核对限流规则', instructions: 'SUB_BG 跑一条慢命令，跑完把结论交回' }],
  })
// 派一个慢的子任务（ADR 0042：停下父对话再继续，子任务由面板在原记录里接着跑）。续接时不再派
if (input.includes('SPAWN_SLOW_HELPER') && input.includes('spawn_agents') && !input.includes('面板说明：上一轮'))
  await panelCall('spawn_agents', { tasks: [{ title: '慢慢查日志', instructions: 'SLOW 慢慢查日志' }] })
// 派一个说完一句就结束、没交结果的子任务（SUB_NO_SUMMARY 只出现在子任务的指令里，见模块顶层的 submit_result）
if (input.includes('SPAWN_NO_SUMMARY') && input.includes('spawn_agents'))
  await panelCall('spawn_agents', {
    tasks: [{ title: '读操作原语', instructions: 'SUB_NO_SUMMARY 继续读操作原语与快照/选择器' }],
  })
// 派一个第一次会卡住的子任务（HELPER_FREEZE_ONCE 见模块顶层）
if (input.includes('SPAWN_FREEZING_HELPER') && input.includes('spawn_agents'))
  await panelCall('spawn_agents', {
    tasks: [{ title: '清理构建目录', instructions: 'HELPER_FREEZE_ONCE 删掉根目录的构建产物' }],
  })
// 一次派两个子任务（API 并发上限的用例：名额是 1 时两个要一个一个跑，对话等它们时不占名额，不会互相等死）
if (input.includes('SPAWN_TWO_SUBS') && input.includes('spawn_agents'))
  await panelCall('spawn_agents', {
    tasks: [
      { title: '限流子任务一', instructions: 'SLOW 限流子任务一' },
      { title: '限流子任务二', instructions: 'SLOW 限流子任务二' },
    ],
  })
// 子对话派「禁止子对话执行」的角色（ADR 0019）：列一步计划，点名那一步派「文档」，
// 面板要把它转交父对话创建，点名的步骤立即标完成。返回的原话记进 .forward，排查“转交没生效”时看面板给了什么
if (input.includes('FORWARD_DOC') && input.includes('spawn_agents')) {
  const plan = await panelCall('set_plan', { title: '补文档', steps: [{ title: '补文档', status: 'running' }] })
  const text = plan?.content?.[0]?.text ?? ''
  const id = /\[>\] (\S+) 补文档/.exec(text)?.[1]
  const r = await panelCall('spawn_agents', {
    tasks: [{ agent: '文档', title: '补文档', instructions: '把这次改动写进 docs/' }],
    ...(id ? { step: id } : {}),
  })
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.forward',
      JSON.stringify({ id, text: r?.content?.[0]?.text ?? '' }) + '\n',
    )
}
// 父对话列一步计划、派一个子对话挂在这一步上等它（ADR 0042：停下再继续，子对话做完要叫醒父对话）。
// 继续执行时续接提示里还有原来的要求，不能再列一遍计划、再派一个
if (
  input.includes('PLAN_KID_WAIT') &&
  input.includes('create_conversation') &&
  input.includes('set_plan') &&
  !input.includes('面板说明：上一轮')
) {
  await panelCall('set_plan', { title: '等子对话', steps: [{ title: '派子对话改登录' }] })
  await panelCall('create_conversation', { title: '改登录', message: 'SLOW 改登录页', step: '1' })
}
// 父对话按工作流做：列一步计划、用 start_workflow 起一次工作流运行挂在这一步上。
// 工作流名字写在要求里（START_WORKFLOW:<名字>），继续执行的续接提示里还有原来的要求，不再开第二个
{
  const wf = /START_WORKFLOW:(\S+)/.exec(input)?.[1]
  if (wf && input.includes('start_workflow') && input.includes('set_plan') && !input.includes('面板说明：上一轮')) {
    await panelCall('set_plan', { title: '按工作流做', steps: [{ title: '工作流做功能' }] })
    await panelCall('start_workflow', { workflow: wf, input: '做功能', title: '工作流做功能', step: '1' })
  }
}
// 工作流运行做完来信（【工作流运行】……等你合回）：像真的父对话一样看过结论后用 finish_workflow 合回，合不回就放弃
{
  const done = /【工作流运行】工作流「[^」]*」（id (\S+?)）：做完了，等你合回/.exec(input)?.[1]
  if (done && input.includes('finish_workflow')) {
    const r = await panelCall('finish_workflow', { id: done, action: 'merge' })
    // 合不回（父对话目录里同一个文件也有没提交的改动）：像真的父对话那样放弃这次运行的改动，不让它一直挂着
    if (r?.isError) await panelCall('finish_workflow', { id: done, action: 'discard' })
  }
}
// 父对话一次派 6 个子对话：每个都带 SLOW_LONG（约 30 秒），测试要在它们同时跑着的时候确认「不再排队、立即执行」
if (input.includes('SPAWN_MANY_CHILDREN') && input.includes('create_conversation')) {
  for (let i = 1; i <= 6; i++)
    await panelCall('create_conversation', { title: `子对话 ${i}`, message: `SLOW_LONG 子对话 ${i} 的任务` })
}
/**
 * 跨轮次记一笔用的文件：放在这一次测试自己的日志旁边，跟着测试目录一起清掉。
 * 以前放系统临时目录、名字又只带项目目录名（都叫 project）：上一次测试留下的标记会让这一次走成另一条路，
 * 本机一直是过的，云端干净机器上每次都不过。
 * 用函数声明：前面的顶层代码先执行，const 那时还没初始化
 */
function markFile(name) {
  return `${process.env.FAKE_CLI_LOG ?? path.join(tmpdir(), 'fake-cli')}.mark-${name}`
}
// 子对话做完：任务里有 SUBMIT_MERGE、面板给了 submit_merge 时，像真的 Agent 一样先派「评审」（完整测试之前），
// 最新一次评审通过之后才请父对话收尾；REVIEW_BLOCK 时第一次评审给 🛑，要先被面板拦下、改完复看才合回去
{
  // 评审子是任务角色（isReviewRole）：它没有面板工具，也不应换收尾流程
  // 交回结果的那一轮 input 里只有「你派出的子任务都结束了…」，不再带用户原话，所以按 [fake-review] 标记驱动后续
  const back = [...input.matchAll(/\[fake-review\] (pass|fail)/g)].at(-1)?.[1]
  // 续接的会话只重发变了的规则、面板工具也按需给（ADR 0027 / 0028）：submit_merge 的说明头一轮给过，
  // 之后这一轮的输入里不一定还有。真 CLI 靠续接的会话记得有这个工具，假 CLI 按会话记一笔，
  // 否则「修好了再合一次」这种续接轮次时有时没有工具说明，用例时好时坏
  const mergeSeen = session ? markFile(`merge-tool-${session}`) : ''
  if (mergeSeen && input.includes('submit_merge')) writeFileSync(mergeSeen, '1')
  const asked =
    input.includes('SUBMIT_MERGE') && (input.includes('submit_merge') || (!!mergeSeen && existsSync(mergeSeen)))
  if (!beganEdit && !isReviewRole() && (asked || back)) {
    const review = (instructions, resume) =>
      panelCall('spawn_agents', {
        tasks: [
          resume
            ? // 复看接着上一次评审的会话，面板只附增量，不用再带交接单
              { title: '评审改动', instructions, resume }
            : {
                agent: '评审',
                title: '评审改动',
                instructions,
                // 第一次派评审要带交接单（ADR 0013，缺 goal / checks 面板会拒绝）
                review: { goal: '写好 child-done.txt', changes: 'child-done.txt — 完成标记', checks: 'npm test：通过' },
              },
        ],
      })
    // 评审是计划里的独立步骤：派的时候标等待中，拿回结论后标完成（面板 submit_merge 前会校验这一步）
    const plan = (steps) => {
      if (process.env.FAKE_CLI_LOG)
        appendFileSync(process.env.FAKE_CLI_LOG + '.plan', JSON.stringify({ kind, steps }) + '\n')
      return panelCall('set_plan', { steps })
    }
    const planOf = (stage) => {
      const code = { title: '改代码', status: 'done' }
      const first = { title: '评审本次改动', status: 'done', review: true }
      const fix = { title: '按评审意见修改', status: 'done' }
      const again = { title: '复看评审', status: 'done', review: true }
      const test = { title: '跑完整测试', status: 'done' }
      if (stage === 'asked') return [code, { title: '评审本次改动', status: 'waiting', review: true }]
      // 评审不通过时先只列到「按评审意见修改」：带着一条没做完的复看去请收尾，会被「计划还有步骤没做完」拦住，测不到评审结论那一道
      if (stage === 'fix') return [code, first, fix]
      if (stage === 'again') return [code, first, fix, { title: '复看评审', status: 'waiting', review: true }]
      return blocked ? [code, first, fix, again, test] : [code, first, test]
    }
    // 交回结果那一轮没有用户原话：这次是不是 🛑 场景、计划里要不要故意漏标 review，都记在文件里（按工作目录区分）
    const flag = markFile(`review-${path.basename(process.cwd())}`)
    if (input.includes('REVIEW_BLOCK')) writeFileSync(flag, '1')
    if (input.includes('NO_REVIEW_PLAN')) writeFileSync(flag + '-noreview', '1')
    const blocked = existsSync(flag)
    const noReview = existsSync(flag + '-noreview')
    // 父对话收到的信里带着子对话的标题（也有 SUBMIT_MERGE），会跟着走到这里：它没有东西要改，写进项目目录反而挡住合回
    const lead = path.join(tmpdir(), `fake-cli-lead-${session}`)
    if (input.includes('finish_child')) writeFileSync(lead, '1')
    // 评审看的是改完的样子：这一轮要写的文件都赶在派评审之前写好，评审之后再冒出来的会被面板当成「又改了」
    const work = () => {
      if (existsSync(lead) || !writesOutput) return
      writeFileSync('child-done.txt', 'done\n')
      writeFileSync(cliOutputFile(kind), CLI_OUTPUT[kind] ?? '')
      if (kind === 'claude' && input.includes('COMMIT')) commitWork()
    }
    const merge = async (extra = {}) => {
      await editsBeforeMerge(session, editAgent())
      const got = await panelCall('submit_merge', {
        note: '改完了',
        tests: 'npm test 通过',
        handoff: { files: 'child-done.txt — 子对话完成的标记', decisions: '只写一个文件' },
        ...extra,
      })
      if (process.env.FAKE_CLI_LOG)
        appendFileSync(process.env.FAKE_CLI_LOG + '.merge', JSON.stringify({ kind, cwd: process.cwd(), got }) + '\n')
      return got
    }
    if (!back) {
      // 第一次评审：任务里有 REVIEW_BLOCK 时让它数落出必须改项。标记写在 instructions 里，
      // 因为评审的 input 还带着子对话的原始需求（含 REVIEW_BLOCK），光看整个 input 分不出是哪一次
      // NO_REVIEW_PLAN：计划里只写标题、不标 review，用来验证「计划里缺少评审步骤」那一道
      work()
      await plan(
        input.includes('NO_REVIEW_PLAN')
          ? [
              { title: '改代码', status: 'done' },
              { title: '评审本次改动', status: 'done' },
            ]
          : planOf('asked'),
      )
      await review(
        `看这次改动的限定范围 diff，第一行写验收结论，再按 🛑 / 💭 / 💅 分级。REVIEW_MARK:${input.includes('REVIEW_BLOCK') ? 'fail' : 'pass'}`,
      )
    } else if (back === 'fail') {
      // 按评审意见改：写一个这次分支独有的文件，否则分支和父分支没差异，合回去不会产生合并提交
      writeFileSync('review-fixed.txt', 'fixed\n')
      // 评审标完成 + 单列一条「按评审意见修改」
      await plan(planOf('fix'))
      // 🛑 没改完却直接请父对话收尾：面板按评审结论拦下，这一轮的拒绝也记下来供测试检查
      const rejected = await merge()
      if (process.env.FAKE_CLI_LOG)
        appendFileSync(
          process.env.FAKE_CLI_LOG + '.review',
          JSON.stringify({ kind, rejected: rejected.isError === true }) + '\n',
        )
      // 改完把复看写进计划（独立步骤、同样标 review），照退回时说的接着上一次评审的会话派；
      // 退回时没点名接着哪一次的（评审没交结论），就重新派一次
      const said = (rejected.content ?? []).map((c) => c.text ?? '').join('\n')
      await plan(planOf('again'))
      await review(
        '改完了，再看一遍限定范围的 diff，第一行给验收结论。REVIEW_MARK:pass',
        /resume 写 "([^"]+)"/.exec(said)?.[1],
      )
    } else {
      if (noReview) {
        // 计划里只有标题、没标 review：先请一次收尾，面板要按「计划里缺少评审步骤」拦下
        const rejected = await merge()
        if (process.env.FAKE_CLI_LOG)
          appendFileSync(
            process.env.FAKE_CLI_LOG + '.review',
            JSON.stringify({ kind, rejected: rejected.isError === true, reason: 'plan' }) + '\n',
          )
      }
      await plan(planOf('pass'))
      await merge()
    }
  }
}
// 用例指定收尾哪个子对话（子对话没请收尾、计划也没做完）：父对话这条路径应当被手口拦下，
// 用来证明「点解决收口计划」只在用户那条路上生效，没有把父对话的收尾也一刀切。
// 只看标记本身，不要求 input 里同时出现工具名：这一轮的用户消息里就带着它
const forcedFinish = /FINISH_CHILD:(\S+)/.exec(input)?.[1]
if (forcedFinish) {
  const got = await panelCall('finish_child', { id: forcedFinish })
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.finish',
      JSON.stringify({ kind, id: forcedFinish, via: 'marker', got }) + '\n',
    )
}
// 父对话收到子对话的收尾请求：像真的 Agent 一样看过验证结果后调用 finish_child 收尾。
// 一轮里可能同时有几个子对话的收尾请求，每个都要处理（只处理第一个会让后面的子对话等到超时）
if (input.includes('finish_child') && !skipWrapOnce(wrapRequestIds(input))) {
  for (const id of [...wrapRequestIds(input), ...nudgeIds(input)]) {
    // 这一轮执行中已经以插话处理过（见 takeSteer）：别再合一次
    if (tookWrap.has(id)) continue
    tookWrap.add(id)
    const got = await panelCall('finish_child', { id })
    if (got?.isError) tookWrap.delete(id)
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(
        process.env.FAKE_CLI_LOG + '.finish',
        JSON.stringify({ kind, id, via: nudgeIds(input).includes(id) ? 'nudge' : 'input', got }) + '\n',
      )
  }
}
// 退出前把插话收到的内容记下来，测试检查插话真的交给了 CLI
process.on('exit', () => {
  if (process.env.FAKE_CLI_LOG && steered.length)
    appendFileSync(process.env.FAKE_CLI_LOG + '.steer', JSON.stringify({ kind, steered }) + '\n')
})
const out = (o) => {
  if (!rpcMode) return process.stdout.write(JSON.stringify(o) + '\n')
  if (o.type === 'event')
    return process.stdout.write(JSON.stringify({ type: 'event', seq: ++rpcSeq, event: o.event }) + '\n')
  if (o.type !== 'result') return
  const ok = o.subtype === 'success'
  const stopReason = ok ? 'end_turn' : 'run_error'
  const usage = o.usage ?? {}
  process.stdout.write(
    JSON.stringify({
      type: 'event',
      seq: ++rpcSeq,
      event: { type: 'run_end', result: { finalText: o.finalText, stopReason, usage } },
    }) + '\n',
  )
  process.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: {
        seq: ++rpcSeq,
        turnId: 'turn_1',
        stopReason,
        finalText: o.finalText,
        ...(ok ? {} : { error: { message: o.error ?? '模拟的失败' } }),
      },
    }) + '\n',
  )
}
/** 一轮结束：非 RPC 直接退出；RPC 等下一次 turn/start（保活）或 session/exit，返回 true 表示进程要退出 */
const exitTurn = async (code = 0) => {
  if (rpcMode) return await Promise.race([rpcExit.then(() => true), waitRpcTurn().then(() => false)])
  process.exit(code)
}
/**
 * 专用回复（优化说明文件、AI 创建这些提示）跑完一轮后：RPC 常驻时等面板关 stdin，
 * 不要往下走去跑通用的回复逻辑；非 RPC 直接退出
 */
const endSpecialTurn = async () => {
  if (!rpcMode) process.exit(0)
  await rpcExit
  process.exit(0)
}
/** 任务里有 COMMIT：像真的 Agent 一样自己提交一次 */
function commitWork() {
  writeFileSync('committed.txt', 'one\ntwo\nthree\n')
  const g = (...a) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', ...a], { stdio: 'ignore' })
  g('add', 'committed.txt')
  // 父对话收到的信里带着子对话标题（也有 COMMIT），会再走到这里：内容没变时没有东西可提交，git 报错会让假 CLI 整个退出
  const staged = spawnSync('git', ['diff', '--cached', '--quiet']).status !== 0
  if (staged) g('commit', '-qm', input.includes('子对话') ? '子对话提交' : 'agent commit')
}
// 工作流里只让第一个节点慢（后面的节点带着上游结果，也会含有 SLOW）
const slow = input.includes('SLOW') && !input.includes('上游节点的结果')
const fail = input.includes('FAIL')
// app-server 的通知
const note = (method, params) => out({ method, params: { threadId: session, turnId: 't1', ...params } })
const codexDone = (status, error) => {
  note('turn/completed', { turn: { id: 't1', status, error: error ? { message: error } : null, items: [] } })
  process.exit(0)
}
// 评审角色把输出文件写进系统临时目录（评的是别人的仓库，不往里加文件）；其余就地写在工作目录
const file = isReviewRole() ? path.join(tmpdir(), cliOutputFile(kind)) : cliOutputFile(kind)
// 「AI 创建」的回复：一段说明 + JSON
const assistText = () => oneshot.assistText(input)
/** 预先放好回答的几种对话：提示词里的标志 → 回答文件名（AI 初始化项目、从项目教训里提取全局教训） */
const PRESET_REPLIES = [
  ['初始化这个项目', 'project-init'],
  ['提取全局教训', 'global-lessons'],
  // AI 排查：要求里带着结论块的格式样例，界面检查放一份写好结论的回答（右栏的结论、证据、修复页签才有东西看）
  ['```diagnosis', 'diagnosis'],
]
const presetReply = () => {
  for (const [mark, name] of PRESET_REPLIES) {
    const file = path.join(homedir(), '.fake-cli-replies', `${name}.md`)
    if (input.includes(mark) && existsSync(file)) return readFileSync(file, 'utf8')
  }
  return null
}
/**
 * 面板自己拼的要求里要调面板工具的几种：标志 → 清单文件名（~/.fake-cli-replies/<名字>.json，格式同 PANEL_SCRIPT）。
 * 阶段报告改了决策退回重出时，要求里没有节点的指令，只能按这句话认出来再交一版
 */
const PRESET_SCRIPTS = [['同样用 submit_report 交新的阶段报告', 'redo-report']]
async function presetScript() {
  for (const [mark, name] of PRESET_SCRIPTS) {
    const file = path.join(homedir(), '.fake-cli-replies', `${name}.json`)
    if (input.includes(mark) && existsSync(file)) await pluginTry(JSON.parse(readFileSync(file, 'utf8')))
  }
}
// 「AI 分析执行结果」：要求里列着能改的工作流 / 节点 / 角色的编号，按编号编一份建议（界面检查要看差异和「应用」，
// 编号每次预置都可能不同，所以不能放固定的回答文件）
const evolutionReply = () => {
  if (!input.includes('```workflow-evolution')) return null
  const node = /- 工作流 workflowId: (\S+?)｜[^\n]*\n {2}- 节点 flowId: (\S+?), nodeId: (\S+?)｜/.exec(input)
  const changes = node
    ? [
        {
          target: 'workflow',
          workflowId: node[1],
          field: 'description',
          value: '交给它的事先确认范围再动手：列出要用到的文件和接口，产出写清楚改了什么、怎么验证的',
          reason: '记录里节点花了较多时间摸索范围，简介里写明做法，选工作流时也更清楚',
        },
        {
          target: 'node',
          workflowId: node[1],
          flowId: node[2],
          nodeId: node[3],
          field: 'tier',
          value: 'medium',
          reason: '这一步不需要最高档，降一档能省 token',
        },
      ]
    : []
  const agent = /- Agent agentId: (\S+?)｜/.exec(input)
  if (agent)
    changes.push({
      target: 'agent',
      agentId: agent[1],
      field: 'description',
      value: '动手前先列出要改的文件和验证方式，做完逐条对照要求自查',
      reason: '记录里同一个范围问题问了两遍，简介写明先确认范围',
    })
  const issues = [
    {
      scope: 'panel',
      category: '执行引擎',
      title: '验收不通过后重做时没有带上一轮的改动摘要',
      detail: '重做的节点重新读了一遍全部文件，耗时比第一轮还长。可以在退回意见里附上上一轮的改动列表。',
      files: ['shared/engine/index.ts'],
    },
    {
      scope: 'project',
      category: '商品卡片',
      title: '价格为空时卡片报错',
      detail: '商品没有价格时 product.price.toFixed 会抛错，整个列表白屏。显示前先判断，没有价格时显示「暂无报价」。',
      files: ['src/components/ProductCard.tsx:7'],
    },
  ]
  const body = JSON.stringify({ summary: '把做法写进简介，降低不必要的模型档位', changes, issues }, null, 2)
  return '这次执行整体完成了需求，下面是可以改进的地方。\n\n```workflow-evolution\n' + body + '\n```'
}
// 回复按当前 input 算：RPC 保活时同一进程会跑下一轮，input 已经换成新的那句
const turnReply = () => {
  if (titleFor !== null) return `「${titleFor}·AI」`
  // 提示词整段是面板拼的、界面检查塞不进关键字的几种对话：看用户目录里有没有预先放好的回答（~/.fake-cli-replies/<名字>.md）
  const preset = presetReply()
  if (preset !== null) return preset
  const evolution = evolutionReply()
  if (evolution !== null) return evolution
  const reviewed = askSummary(input)
  if (reviewed !== null) return reviewed
  if (oneshot.isAssist(input)) return assistText()
  // FAKE_EMPTY：只回一句「我先…」就收尾（复现模型只报准备语、不调工具）。
  // 用来测面板照常收尾、不再按文字猜「没做完」去催；连工具都不发（emptyTurn），否则这条回复就不只是一句话。
  // 面板的收尾自检（ADR 0041）：确认做完了，不再调工具；回复带标记，端到端测试据此确认自检交到了 CLI
  if (input.includes('（收尾自检）')) return 'SELF_CHECK_GOT 这次的事已经做完了。'
  if (input.includes('FAKE_EMPTY')) return '我先把工作区更新到最新，顺便确认分支和本地改动的基线。'
  // REPLY_FILE(<文件>)：回复就是这个文件的内容。界面检查要一段指定的 Markdown 结果（阶段确认的审阅弹窗）时用
  const replyFile = input.match(/REPLY_FILE\(([^)]+)\)/)?.[1]
  if (replyFile && existsSync(replyFile)) return readFileSync(replyFile, 'utf8')
  const verdict = input.includes('submit_verdict 工具交验收结论')
    ? input.includes('第 1 轮验收')
      ? '\n验收结论：不通过'
      : '\n验收结论：通过'
    : ''
  // LONGOUT：第一个节点输出一份很长的结果（测试交接内容超过上限时存成文件）
  const long =
    input.includes('LONGOUT') && !input.includes('上游节点的结果') ? `\n${'很长的方案。'.repeat(1000)}结尾` : ''
  // 后面有条件连线的节点要给出结论：任务里有 BRANCHNO 时给「不通过」，用户补充了 GATEFIXED（修好了）后给「通过」
  const branch = input.includes('submit_verdict 工具交结论')
    ? `\n结论：${input.includes('BRANCHNO') && !input.includes('GATEFIXED') ? '不通过' : '通过'}`
    : ''
  // 主 Agent 的调度轮：评估节点时写 dispatch 决定。节点说明里有 MAINREWORK 时第一次评估退回，
  // 有 MAINDELEGATE:<工作流 id> 时第一次评估委派给它，有分支时按 BRANCHNO 选；流程完成时给一段最终结果
  // 主 Agent 的决定走 dispatch 工具（见模块顶层的 dispatchFor），回复里只写给人看的话
  const dispatch = input.includes('## 事件：流程完成')
    ? '\n最终结果：主 Agent 整理好了'
    : input.includes('## 事件：子 Agent 提问')
      ? '\n主 Agent 的回答：用方案一'
      : ''
  // 子对话收尾前派的评审（agent 写「评审」）：按分级给意见，最后一行给验收结论。
  // 结论由派它的子对话在 instructions 里用 REVIEW_MARK:pass / REVIEW_MARK:fail 指定（取最后一次），
  // 不能光看「input 里有没有 REVIEW_BLOCK」：评审的 input 里也带着子对话的原始需求。
  // 结尾的 [fake-review] pass/fail 是给下一轮识别用的：它会把这段输出作为子任务结果交回给派它的子对话。
  // 角色设定走 CLI 的 system prompt（在 args 或 systemText 里，不在 input），所以拼起来看才认得出来它是评审
  const roleText = [input, ...args, systemText].join('\n')
  if (roleText.includes('你负责独立评审') && askReport(roleText)) return askReport(roleText)
  const mark = [...roleText.matchAll(/REVIEW_MARK:(pass|fail)/g)].at(-1)?.[1] ?? 'pass'
  const review = roleText.includes('你负责独立评审')
    ? mark === 'fail'
      ? '\n验收结论：不通过\n🛑 必须改：child-done.txt 只写了一行，补上改了什么。\n[fake-review] fail'
      : '\n验收结论：通过\n💭 建议：提交说明可以再具体一点。\n[fake-review] pass'
    : ''
  // 评审子任务按约定把验收结论写在第一行：门禁先读首行，长报告被截断时也不会丢结论。
  // REVIEW_QUIET：不带给下一轮识别的标记，后面怎么收尾由用例自己一步步发，不让上面的收尾流程接手
  if (review)
    return `${(roleText.includes('REVIEW_QUIET') ? review.replace(/\n\[fake-review\].*/, '') : review).trim()}

这是 ${kind} 的回复。收到 ${input.length} 个字符的任务描述。`
  // 面板自动询问子对话状态（长时间没有输出）：回复带上标记，端到端测试据此确认它真的收到了
  const statusGot = input.includes('【状态询问】') ? '\nSTATUS_ASK_GOT' : ''
  // 面板推它「计划没做完，接着做」：回复带上标记，端到端测试据此确认推送真的交到了 CLI
  const planNudgeGot = input.includes('你的计划才做了') ? '\nPLAN_NUDGE_GOT' : ''
  const noPlanGot = input.includes('（收尾自检）') ? '\nNOPLAN_NUDGE_GOT' : ''
  // 子任务交结果走 submit_result 工具（见模块顶层那段），回复里只写给人看的一句
  const subSummary = input.includes('你还没有用 submit_result') ? '\n\nSUB_RESULT_GOT 补交了结果。' : ''
  return `这是 ${kind} 的回复。收到 ${input.length} 个字符的任务描述。${verdict}${branch}${dispatch}${long}${notesGot}${statusGot}${planNudgeGot}${noPlanGot}${subSummary}`
}
// 写配置文件接的 CLI 同一目录里第一轮叫 agent-panel、同时在跑的另几轮带后缀，按参数和文件名找这一轮的那一项（最后写进去的）
// 写配置文件接的 CLI 每一轮用自己的名字（panel-xxxxxx），按参数和文件名找这一轮的那一项
// Pi 的桥接扩展在面板自己的临时目录里，用 -e 的绝对路径加载
// 用函数声明：panelCall 与 panelMcpUrl 在模块顶层先执行，const 那时还没初始化（TDZ），取地址会直接抛错
function panelExt() {
  return args.find((a, i) => args[i - 1] === '-e' && /agent-panel-(agent-)?panel[\w-]*\.ts$/.test(a))
}
// 真的 CLI 只在启动时读一次 MCP 配置，之后一直连那个地址；这里也在启动时记下（见文件顶部的 panelMcpUrl.atStart）。
// 以前每次用到才去读工作目录里的配置文件：同一个项目目录里前一个对话收尾还原配置、别的对话加了自己的那一项时，
// 读到的可能已经不是这一轮的（最后一项是别人的、或者文件刚被删掉），假 CLI 崩掉或连到别的对话的通道上，
// e2e 偶发「预热完停在等下一句」超时。有钩子转发地址（面板给这一轮的通道地址加 /hook）时按它认出自己的那一项
function panelMcpUrl() {
  if (panelMcpUrl.atStart) return panelMcpUrl.atStart
  if (kind === 'pi') return /new URL\('([^']+)'\)/.exec(readFileSync(panelExt(), 'utf8'))[1]
  const cfg = JSON.parse(readFileSync(kind === 'custom' ? '.custom/settings.json' : '.mcp.json', 'utf8'))
  const keys = Object.keys(cfg.mcpServers).filter((k) => /^(agent-)?panel/.test(k))
  const urls = keys.map((k) => cfg.mcpServers[k].httpUrl ?? cfg.mcpServers[k].url)
  const own = process.env.AGENT_PANEL_HOOK_URL?.replace(/\/hook$/, '')
  return urls.find((u) => u === own) ?? urls.at(-1)
}

// 没有插话协议的 CLI（Command Code）：用户在执行中补充的要求会登记给它，模型用面板的工具取走。
// FAKE_NOTES 时反复取（等页面把补充发过来，最多 6 秒），拿到的话写进回复和日志
let notesGot = ''
if (input.includes('FAKE_NOTES') && !rpcMode && (kind === 'commandcode' || kind === 'custom' || kind === 'pi')) {
  const url = panelMcpUrl()
  // 像真实 CLI 一样按 SSE 读：面板的提问工具用流式响应（等用户回答期间发心跳），别的接口是普通 JSON
  const rpc = (id, method, params) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }).then(async (r) => {
      const text = await r.text()
      const data = text.split('\n').filter((l) => l.startsWith('data:'))
      return JSON.parse(data.length ? data[data.length - 1].slice(5).trim() : text)
    })
  await rpc(1, 'initialize', {})
  const tools = (await rpc(2, 'tools/list', {})).result.tools.map((x) => x.name)
  for (let i = 0; i < 40 && !notesGot; i++) {
    const text = (await rpc(3, 'tools/call', { name: 'read_user_notes', arguments: {} })).result.content[0].text
    if (text === '没有新的补充') await sleep(150)
    else notesGot = `\n取到的补充：${text}`
  }
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.notes',
      JSON.stringify({ kind, tools, got: notesGot, hint: input.includes('read_user_notes') }) + '\n',
    )
}

// 一次性执行（stdin 传一个任务、跑一轮就退出）用的回复；RPC 保活时每轮用 turnReply() 重算
const reply = turnReply()
// 空回合：这一轮只回一句准备语，连工具都不调（复现「只回一句话就结束」）
// PLAN_STALL 被推之后仍然原地不动（计划停在「跑检查」）：也是空回合。面板提醒不限次数，只有连着几次都没动手才停（空转保护）
const emptyTurn =
  input.includes('FAKE_EMPTY') ||
  input.includes('（收尾自检）') ||
  (input.includes('你的计划才做了') && input.includes('「跑检查」'))
// HOOK_MODE：照真的 Claude Code 跑结束前钩子（见 claudeStopHook）；在 input 被钩子的说明换掉之前先记下
const hookMode = input.includes('HOOK_MODE')
// 一个字都不回、也不报用量的一轮：CLI 报这一轮「成功」，面板什么都没收到。
// 复现「网关吞掉请求后空成功收尾」——面板要把它报成错误，不能当成已完成并保活。
const silentTurn = () => input.includes('FAKE_SILENT')

// HOLD_STEER：这一轮不靠固定时长模拟「在忙」，而是一直挂到真的收到带【收尾请求】的插话（或超时）才继续。
// 用 SLOW 那段固定时长当同步点时，子对话跑完 begin_edit、评审、再请收尾往往已经超过了那个窗口，
// 收尾请求就退化成普通新一轮 input，插话那条路根本没被跑到（用例假通过）。
// 等待期间必须一直有输出：面板按「交出消息后多久没有任何输出」判卡住（AGENT_PANEL_NO_RESPONSE_MS，e2e 里 2 秒），
// 静默等下去会被判成卡住，之后来的消息改走 restartStalled 把这一轮停掉重开，收尾请求就不再是插话（实测复现过）。
// 真 Agent 忙的时候也一直在思考，这里用 thinking 事件模拟，间隔 1 秒。
// 保活输出只实现了 claude（thinking 事件）：别家 CLI 的保活写法不同，要拿 HOLD_STEER 测别的 CLI 得先补上。
if (input.includes('HOLD_STEER')) {
  const t0 = Date.now()
  // 上限和用例等子对话合回的 60 秒对齐：CI 上 10 个分片并行时，子对话走到 submit_merge 可能超过 30 秒
  const holdMs = Number(process.env.FAKE_HOLD_STEER_MS) || 60000
  while (!interrupted && steerCount === 0 && Date.now() - t0 < holdMs) {
    await sleep(1000)
    if (kind === 'claude')
      out({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '.' } },
      })
  }
}

// 真的 CLI 一开始就报告会话 id，慢的时候也先报，测试「中断恢复」要用
if (slow && kind === 'claude')
  out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', cwd: process.cwd() })
for (let i = 0; i < (slow ? slowRounds(input) : 1) && !interrupted; i++) await sleep(slow ? SLOW_ROUND_MS : TURN_MS)
// 被中断：像真的 CLI 一样结束这一轮，进程自己退出
if (interrupted) {
  if (kind === 'codex') {
    out({
      method: 'turn/completed',
      params: { threadId: session, turnId: 't1', turn: { id: 't1', status: 'interrupted', items: [] } },
    })
  } else if (kind === 'claude') {
    out({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'interrupted',
      session_id: session,
      usage: {},
    })
  } else if (rpcMode) {
    // 告诉面板这一轮被中断了，然后等 session/exit
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { seq: ++rpcSeq, turnId: 'turn_1', stopReason: 'interrupted' },
      }) + '\n',
    )
    await rpcExit
  } else if (piRpc) {
    // Pi 中断后以 agent_settled(aborted) 结束这一轮
    out({ type: 'agent_settled', aborted: true })
    await piRpcExit
  }
  process.exit(0)
}
// Codex 的压缩和审查
if (kind === 'codex' && appOp === 'compact') {
  note('item/completed', { item: { id: 'cc', type: 'contextCompaction' } })
  codexDone('completed')
}
if (kind === 'codex' && appOp === 'review') {
  note('item/started', { item: { id: 'a9', type: 'agentMessage', text: '' } })
  note('item/agentMessage/delta', { itemId: 'a9', delta: '{"findings":[]}' })
  note('item/completed', { item: { id: 'rv', type: 'exitedReviewMode', review: '审查结论：没有发现问题。' } })
  codexDone('completed')
}
// Claude Code 的 /compact
if (kind === 'claude' && input === '/compact') {
  out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', cwd: process.cwd() })
  out({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: session,
    compact_metadata: { trigger: 'manual', pre_tokens: 9000 },
  })
  out({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: session, usage: {} })
  process.exit(0)
}

// 「AI 优化说明文件」：回一句说明和完整的新文件（在原内容后面补一节），只用 Command Code 的格式
if (input.startsWith('你在帮忙优化项目根目录下的说明文件') && kind === 'commandcode') {
  const old = input.match(/<<<文件开始\n([\s\S]*)\n文件结束>>>/)?.[1] ?? ''
  const text = `补上了常用命令。\n\n\`\`\`markdown\n${old}\n\n## 常用命令\n\n\`\`\`bash\nnpm test\n\`\`\`\n\`\`\``
  out({ type: 'event', event: { type: 'run_start', sessionId: session } })
  out({ type: 'event', event: { type: 'message_end', content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', sessionId: session, usage: {}, durationMs: 1, finalText: text })
  await endSpecialTurn()
}
// 「AI 创建」的提示：只回一段说明 + JSON（JSON 怎么指定见 oneshot-replies.mjs）
// Pi 走下面的正常流程（先调工具再回复），用来测工具行在 AI 创建里也会结束
if (oneshot.isAssist(input) && kind !== 'pi') {
  const text = presetReply() ?? assistText()
  if (kind === 'claude') {
    out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', cwd: process.cwd() })
    out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] } })
    out({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: text,
      session_id: session,
      total_cost_usd: 0,
      usage: {},
    })
  } else if (kind === 'codex') {
    note('item/reasoning/summaryTextDelta', { itemId: 'r0', delta: '想一想怎么配置', summaryIndex: 0 })
    for (const part of text.match(/[\s\S]{1,40}/g)) note('item/agentMessage/delta', { itemId: 'a0', delta: part })
    note('item/completed', { item: { id: 'a0', type: 'agentMessage', text } })
    codexDone('completed')
  } else {
    out({ type: 'event', event: { type: 'run_start', sessionId: session } })
    out({ type: 'event', event: { type: 'message_end', content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', sessionId: session, usage: {}, durationMs: 1, finalText: text })
  }
  process.exit(0)
}

// UI 设计的对话：按 -c mcp_servers.design.url 调设计工具（MCP）改，回复只写普通文字。
// 要求里 FAKE_MCP:<一组 [工具名, 参数]> 时依次调这些工具；FAKE_DESIGN:<一行 JSON> 时把 root、components、ops、images、
// style、question 换成对应的工具调用，reply 作为回复。工具报错后有 FAKE_DESIGN2: 时接着按它改（像 AI 看到错误后修正），
// 收到「还有问题」的重试提示时直接用 FAKE_DESIGN2:
const mcpUrl = args.map((a) => a.match(/^mcp_servers\.design\.url="(.*)"$/)?.[1]).find(Boolean)
if (/^你是(游戏|网页) UI 设计助手/.test(input) && kind === 'codex' && mcpUrl) {
  let id = 0
  const rpc = async (method, params) => {
    const r = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    })
    return (await r.json()).result
  }
  const tool = async (name, args) => {
    const r = await rpc('tools/call', { name, arguments: args })
    note('item/completed', {
      item: {
        id: `t${id}`,
        type: 'mcpToolCall',
        server: 'design',
        tool: name,
        arguments: args,
        status: r.isError ? 'failed' : 'completed',
        ...(r.isError ? { error: { message: r.content[0].text } } : { result: { content: r.content } }),
      },
    })
    return r
  }
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake' } })
  const tools = (await rpc('tools/list', {})).tools.map((t) => t.name)
  const pick = (tag) => [...input.matchAll(new RegExp(`${tag}:(.*)`, 'g'))].at(-1)?.[1]?.trim()
  let text
  if (/FAKE_MCP:/.test(input)) {
    const results = []
    for (const [name, a] of JSON.parse(pick('FAKE_MCP'))) results.push((await tool(name, a)).content[0].text)
    const check = await tool('check', {})
    text = `工具改好了（${tools.length} 个工具）：${results.join('；')}；检查：${check.content[0].text}`
  } else {
    const apply = async (j) => {
      let failed = false
      const call = async (name, a) => (failed = (await tool(name, a)).isError || failed)
      for (const c of j.components ?? [])
        await call('create_components', { items: [{ name: c.Name, size: c.DesignSize, root: c.Root }] })
      if (j.images?.length) await call('add_images', { images: j.images })
      if (j.root) {
        const cur = JSON.parse((await tool('get_tree', {})).content[0].text)
        await call('replace_widget', { name: cur.Name, widget: j.root })
      }
      if (j.ops?.length) await call('edit', { ops: j.ops })
      if (j.style) await call('set_design', { style: j.style })
      if (j.designSize) await call('set_design_size', j.designSize)
      if (j.question) await call('ask_user', { questions: [j.question] })
      return failed
    }
    const second = pick('FAKE_DESIGN2')
    let j = JSON.parse((input.includes('还有问题') && second) || pick('FAKE_DESIGN') || '{}')
    if ((await apply(j)) && second && !input.includes('还有问题')) await apply((j = JSON.parse(second)))
    await tool('check', {})
    text = j.reply ?? '好了'
  }
  for (const part of text.match(/[\s\S]{1,40}/g)) note('item/agentMessage/delta', { itemId: 'a0', delta: part })
  note('item/completed', { item: { id: 'a0', type: 'agentMessage', text } })
  codexDone('completed')
}
// UI 项目提示词：生成时给两条，翻译时把每条中文原样配上 EN: 前缀
if (input.startsWith('你在帮用户整理游戏 UI 生图用的提示词') && kind === 'codex') {
  const items = input.includes('翻译成给生图 AI 用的英文')
    ? JSON.parse(input.match(/条数和顺序不变：\n(.*)/)[1]).map((x) => ({ ...x, en: `EN:${x.zh}` }))
    : [
        { category: 'style', zh: '蒸汽朋克', en: 'steampunk' },
        { category: 'material', zh: '黄铜齿轮', en: 'brass gears' },
      ]
  const text = `\`\`\`json\n${JSON.stringify({ prompts: items })}\n\`\`\``
  note('item/completed', { item: { id: 'a0', type: 'agentMessage', text } })
  codexDone('completed')
}
// Codex 的 image_gen：每张图一个 imageGeneration 条目，第一张写到 savedPath，其余只给 base64；
// 描述里有 IMGFAIL 时报生成失败
if (input.startsWith('请用内置的 image_gen') && kind === 'codex') {
  // 按每行带过滤字节的 RGB 原始数据拼一张 PNG（base64）
  const pngOf = (W, H, raw) => {
    const chunk = (type, body) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(body.length, 0)
      head.write(type, 4, 'ascii')
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
      return Buffer.concat([head, body, crc])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(W, 0)
    ihdr.writeUInt32BE(H, 4)
    ihdr[8] = 8
    ihdr[9] = 2
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]).toString('base64')
  }
  let png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  // 图标表：纯绿底，每个图标一个 20×20 的色块放在各自的格子正中；描述里有 MISS3 时第 3 个图标「漏画」
  const grid = input.match(
    /(\d+) separate, individual icons of the same size, laid out one after another in a strict, evenly spaced grid of (\d+) columns × (\d+) rows/,
  )
  if (grid) {
    const [n, cols, rows] = grid.slice(1).map(Number)
    const W = cols * 40
    const H = rows * 40
    const raw = Buffer.alloc((W * 3 + 1) * H)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = Math.floor(y / 40) * cols + Math.floor(x / 40)
        const inside = x % 40 >= 10 && x % 40 < 30 && y % 40 >= 10 && y % 40 < 30
        const on = inside && i < n && !(input.includes('MISS3') && i === 2)
        raw.set(on ? [200, 40 + i * 30, 40] : [0, 255, 0], y * (W * 3 + 1) + 1 + x * 3)
      }
    png = pngOf(W, H, raw)
  }
  // UI 设计的零部件图（需求单里有 UI PARTS SHEETS）：纯绿底上三块分开的色块（一个大框、两个小块），面板按连通块切出 3 块
  if (/UI PARTS SHEETS/.test(input)) {
    const W = 300
    const H = 160
    const boxes = [
      [20, 20, 140, 110, [180, 140, 60]],
      [190, 20, 80, 50, [120, 90, 170]],
      [190, 100, 80, 40, [200, 80, 60]],
    ]
    const raw = Buffer.alloc((W * 3 + 1) * H)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const b = boxes.find(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh)
        raw.set(b ? b[4] : [0, 255, 0], y * (W * 3 + 1) + 1 + x * 3)
      }
    png = pngOf(W, H, raw)
  }
  const n = Number(input.match(/生成 (\d+) 张图片/)?.[1] ?? 1)
  for (let i = 0; i < n; i++) {
    const id = `ig${i}`
    if (input.includes('IMGFAIL')) {
      note('item/completed', {
        item: { id, type: 'imageGeneration', status: 'failed', failure: { message: '内容不符合政策' } },
      })
      continue
    }
    let savedPath
    if (i === 0) {
      savedPath = `${process.cwd()}/fake-${process.pid}.png`
      writeFileSync(savedPath, Buffer.from(png, 'base64'))
    }
    note('item/started', { item: { id, type: 'imageGeneration', status: 'inProgress', revisedPrompt: 'a button' } })
    note('item/completed', {
      item: {
        id,
        type: 'imageGeneration',
        status: 'completed',
        revisedPrompt: 'a button',
        result: savedPath ? '' : png,
        savedPath,
      },
    })
  }
  codexDone('completed')
}

// 像没登录的 CLI 一样报一句错，然后一直卡着不输出（测试空闲超时）。
// 面板判定它没有响应、接回会话重开时提示里带「一直没有回应」：那一轮照常回复，
// 用来测「长时间没有输出时自动询问」之后还能收到回复
// HANG_FOREVER：接回会话重开也一直卡着（测「重启没恢复 → 新开子对话接手」）；接手的子对话（派单带「【接手】」）照常回复
if (input.includes('HANG_FOREVER') && !input.includes('【接手】'))
  await new Promise(() => setInterval(() => {}, 60_000))
if (input.includes('HANG') && !input.includes('一直没有回应') && !input.includes('【接手】')) {
  process.stderr.write('Invalid API key · Please run /login\n')
  await new Promise(() => setInterval(() => {}, 60_000))
}

// 没有提问通道的 CLI（Command Code、自定义 CLI）：面板在工作目录里写了 MCP 配置，按 FAKE_ASK:<参数 JSON> 调 ask_user，
// 等用户回答后把工具返回的话当作回复
const askArgs = input.match(/FAKE_ASK:(.*)/)?.[1]
if (askArgs && (kind === 'custom' || kind === 'commandcode' || kind === 'pi')) {
  const url = panelMcpUrl()
  // 像真实 CLI 一样按 SSE 读：面板的提问工具用流式响应（等用户回答期间发心跳），别的接口是普通 JSON
  const rpc = (id, method, params) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }).then(async (r) => {
      const text = await r.text()
      const data = text.split('\n').filter((l) => l.startsWith('data:'))
      return JSON.parse(data.length ? data[data.length - 1].slice(5).trim() : text)
    })
  await rpc(1, 'initialize', {})
  const tools = (await rpc(2, 'tools/list', {})).result.tools.map((x) => x.name)
  const got = (await rpc(3, 'tools/call', { name: 'ask_user', arguments: JSON.parse(askArgs) })).result.content[0].text
  if (process.env.FAKE_CLI_LOG)
    appendFileSync(
      process.env.FAKE_CLI_LOG + '.askbridge',
      JSON.stringify({ kind, tools, got, hint: input.includes('ask_user') }) + '\n',
    )
  const text = `收到：${got}`
  if (kind === 'pi') {
    const msg = { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', usage: {} }
    // RPC 模式没有会话头，以 agent_settled 结束；JSON 模式还是以会话头开始
    if (!piRpc) out({ type: 'session', version: 3, id: session, cwd: process.cwd() })
    if (piRpc) out({ type: 'turn_start' })
    out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
    if (piRpc) out({ type: 'message_end', message: msg })
    out({ type: 'agent_end', messages: [msg] })
    if (piRpc) {
      out({ type: 'agent_settled', aborted: false })
      await piRpcExit
    }
  } else if (kind === 'custom') {
    const at = new Date().toISOString()
    out({ type: 'init', timestamp: at, session_id: session, model: 'custom-fake' })
    out({ type: 'message', timestamp: at, role: 'assistant', content: text, delta: true })
    out({
      type: 'result',
      timestamp: at,
      status: 'success',
      stats: { total_tokens: 1, input_tokens: 1, output_tokens: 1, duration_ms: 1, tool_calls: 1 },
    })
  } else {
    out({ type: 'event', event: { type: 'run_start', sessionId: session } })
    out({ type: 'event', event: { type: 'message_end', content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', sessionId: session, usage: {}, durationMs: 1, finalText: text })
  }
  process.exit(0)
}

// 自定义 CLI 的 --output-format stream-json
if (kind === 'custom') {
  const at = new Date().toISOString()
  out({ type: 'init', timestamp: at, session_id: session, model: 'custom-fake' })
  out({ type: 'message', timestamp: at, role: 'user', content: input })
  out({
    type: 'tool_use',
    timestamp: at,
    tool_name: 'read_file',
    tool_id: 'g1',
    parameters: { absolute_path: `${process.cwd()}/README.md` },
  })
  out({ type: 'tool_result', timestamp: at, tool_id: 'g1', status: 'success', output: '# README' })
  writeFileSync(file, CLI_OUTPUT.custom)
  out({
    type: 'tool_use',
    timestamp: at,
    tool_name: 'write_file',
    tool_id: 'g2',
    parameters: { file_path: file, content: 'g\n' },
  })
  out({ type: 'tool_result', timestamp: at, tool_id: 'g2', status: 'success', output: '' })
  for (const part of reply.match(/.{1,6}/g))
    out({ type: 'message', timestamp: at, role: 'assistant', content: part, delta: true })
  out({
    type: 'result',
    timestamp: at,
    status: fail ? 'error' : 'success',
    ...(fail ? { error: { type: 'FatalError', message: '模拟的失败' } } : {}),
    stats: { total_tokens: 5200, input_tokens: 5000, output_tokens: 200, duration_ms: 10, tool_calls: 2 },
  })
  process.exit(fail ? 1 : 0)
}

// Pi 的会话事件（--mode json / --mode rpc 共用）：JSON 模式第一行是会话头，RPC 模式用 get_state 拿会话 id
if (kind === 'pi') {
  const usage = (input, output) => ({
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
  })
  const assistant = (content, extra = {}) => ({
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'pi-fake',
    usage: usage(4000, 100),
    stopReason: 'stop',
    ...extra,
  })
  // 压缩：和真的 Pi 一样先发 compaction_start / compaction_end，再回 compact 的结果
  if (piCompact) {
    const result = { summary: '摘要', firstKeptEntryId: 'e1', tokensBefore: 9000, estimatedTokensAfter: 1200 }
    out({ type: 'compaction_start', reason: 'manual' })
    out({ type: 'compaction_end', reason: 'manual', result, aborted: false, willRetry: false })
    out({ type: 'response', command: 'compact', id: piCompact, success: true, data: result })
    await piRpcExit
    process.exit(0)
  }
  // 模型在前台跑 sleep 等 CI：插话要等这条命令跑完才会被取走，面板应当 abort 掉它、把插话作为新的一句交回来
  if (piRpc && input.includes('FAKE_PI_SLEEP')) {
    out({ type: 'agent_start' })
    out({ type: 'turn_start' })
    out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '等 CI 跑完' } })
    out({
      type: 'tool_execution_start',
      toolCallId: 's1',
      toolName: 'bash',
      args: { command: 'sleep 120; gh pr checks 14' },
    })
    const abortId = await new Promise((r) => {
      piSleepAbort = r
      setTimeout(() => r(null), 20000)
    })
    if (abortId === null) {
      out({
        type: 'tool_execution_end',
        toolCallId: 's1',
        toolName: 'bash',
        result: { content: [{ type: 'text', text: 'done' }] },
        isError: false,
      })
      out({ type: 'agent_settled', aborted: false })
      await piRpcExit
      process.exit(0)
    }
    out({
      type: 'tool_execution_end',
      toolCallId: 's1',
      toolName: 'bash',
      result: { content: [{ type: 'text', text: 'Command aborted' }] },
      isError: true,
    })
    const stopped = assistant([], { stopReason: 'aborted' })
    out({ type: 'message_end', message: stopped })
    out({ type: 'agent_end', messages: [stopped] })
    out({ type: 'agent_settled', aborted: true })
    const next = new Promise((r) => (piNextPrompt = r))
    out({ type: 'response', command: 'abort', id: abortId, success: true })
    const text = await next
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(process.env.FAKE_CLI_LOG + '.redirect', JSON.stringify({ text }) + '\n')
    out({ type: 'turn_start' })
    const reply = assistant([{ type: 'text', text: '好的，马上推送' }])
    out({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '好的，马上推送' },
    })
    out({ type: 'message_end', message: reply })
    out({ type: 'agent_end', messages: [reply] })
    out({ type: 'agent_settled', aborted: false })
    await piRpcExit
    process.exit(0)
  }
  // RPC 模式没有会话头，面板用 get_state 拿会话 id
  if (!piRpc) out({ type: 'session', version: 3, id: session, timestamp: new Date().toISOString(), cwd: process.cwd() })
  out({ type: 'agent_start' })
  out({ type: 'turn_start' })
  out({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: input }] } })
  out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '先看看' } })
  out({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'read', args: { path: 'README.md' } })
  out({
    type: 'tool_execution_end',
    toolCallId: 'p1',
    toolName: 'read',
    result: { content: [{ type: 'text', text: '# README' }] },
    isError: false,
  })
  writeFileSync(file, CLI_OUTPUT.pi)
  out({ type: 'tool_execution_start', toolCallId: 'p2', toolName: 'write', args: { path: file, content: 'p\n' } })
  out({
    type: 'tool_execution_end',
    toolCallId: 'p2',
    toolName: 'write',
    result: { content: [{ type: 'text', text: `Successfully wrote 2 bytes to ${file}` }] },
    isError: false,
  })
  for (const part of reply.match(/.{1,6}/gs))
    out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: part } })
  const last = fail
    ? assistant([], { stopReason: 'error', errorMessage: '模拟的失败' })
    : assistant([{ type: 'text', text: reply }])
  out({ type: 'message_end', message: last })
  out({ type: 'agent_end', messages: [last] })
  if (piRpc) {
    out({ type: 'agent_settled', aborted: !!interrupted })
    // 常驻进程：等面板关 stdin 再退出（和真的 Pi 一样）
    await piRpcExit
  }
  // Pi 出错时退出码也是 0
  process.exit(0)
}

if (kind === 'claude' && ((input.includes('ONLY_TALK') && args.includes('--resume')) || isAskReview(input))) {
  // ONLY_TALK：续接起来的第一轮只回一句话、什么工具都不调，进程照样留着等下一句。用户点「审查改动」的那两轮也只派评审、说话和提问，不改文件
  out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', cwd: process.cwd() })
  await claudeNextTurn(input)
  claudeTurnDone = true
} else if (kind === 'claude') {
  out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', cwd: process.cwd() })
  if (input.includes('REJECT_HISTORY') && args.includes('--resume')) {
    rejectHistory()
    process.exit(1)
  }
  // 供应商连不上：接口地址里带 down503 的那家一直回 503，带 downnet 的断网。
  // 看地址、不看输入里的词：面板续接重试的那几轮输入里没有原话，换到别家以后开的新会话又带着原话，按词判两头都不对
  const down = /down503|downnet/.exec(process.env.ANTHROPIC_BASE_URL ?? '')?.[0]
  if (down) {
    out({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result:
        down === 'down503'
          ? 'API Error: 503 {"type":"error","error":{"type":"api_error","message":"Service Unavailable"}}'
          : 'API Error: Unable to connect to API (ECONNREFUSED)',
      session_id: session,
      usage: {},
      total_cost_usd: 0,
    })
    process.exit(1)
  }
  // 门禁放行（ADR 0070）和「本对话不再询问」：任务里有 GATE_TRY:<一行 JSON 数组> 时，对每一项 {tool, input, gate}
  // 先跑工具前钩子；被拦就像真的 Agent 那样调 request_override 请用户放行，再跑一次钩子。每项的结果记进 .gate
  const plugTry = /PLUGIN_TRY:(\[.*\])/.exec(input)?.[1]
  if (plugTry) await pluginTry(JSON.parse(plugTry))
  await toolRowsTry()
  // PANEL_SCRIPT(<文件>)：同一件事，清单放在文件里。界面检查要带着大段指定内容调一次工具（阶段报告、后台命令）时用，
  // 提示词里不用塞一长串 JSON
  const scriptFile = /PANEL_SCRIPT\(([^)]+)\)/.exec(input)?.[1]
  if (scriptFile && existsSync(scriptFile)) await pluginTry(JSON.parse(readFileSync(scriptFile, 'utf8')))
  await presetScript()
  // GATE_FILE(<文件>)：同一份清单放在文件里（界面检查用，提示词和对话标题里不带一长串 JSON）。
  // 项上带 show 的先像真的 Claude Code 那样报一行 tool_use（对话里出工具卡片），钩子放行后补一条结果
  const gateFile = /GATE_FILE\(([^)]+)\)/.exec(input)?.[1]
  const gateTry =
    gateFile && existsSync(gateFile) ? readFileSync(gateFile, 'utf8') : /GATE_TRY:(\[.*\])/.exec(input)?.[1]
  if (gateTry)
    for (const [i, g] of JSON.parse(gateTry).entries()) {
      if (g.show)
        out({
          type: 'assistant',
          message: { id: `mg${i}`, content: [{ type: 'tool_use', id: `gate${i}`, name: g.tool, input: g.input }] },
        })
      const first = claudePreTool(`gate${i}`, g.tool, g.input)
      if (g.show && !first)
        out({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: `gate${i}`, content: g.result ?? '' }],
          },
        })
      const got = first ? await panelCall('request_override', { gate: g.gate, reason: '用户说：照做' }) : null
      const again = first ? claudePreTool(`gate${i}b`, g.tool, g.input) : null
      if (process.env.FAKE_CLI_LOG)
        appendFileSync(
          process.env.FAKE_CLI_LOG + '.gate',
          JSON.stringify({ i, gate: g.gate, blocked: !!first, got, again: !!again }) + '\n',
        )
    }
  // 空回合：这一轮只说一句准备语就结束，不调任何工具（零工具 + 零改动才能触发面板的空回合判定）
  if (emptyTurn) {
    out({
      type: 'stream_event',
      event: { type: 'message_start', message: { id: 'm1', model: 'claude-fake', usage: { input_tokens: 10 } } },
    })
    out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: reply }] } })
    out({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 20 } } })
    const final = hookMode ? claudeHookLoop(reply) : reply
    out({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: final,
      session_id: session,
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 20 },
    })
    process.exit(0)
  }
  // 一个字都不回：只报这一轮成功，没有正文也没有用量（网关把请求吞掉时就是这样）
  if (silentTurn()) {
    out({ type: 'result', subtype: 'success', is_error: false, session_id: session })
    process.exit(0)
  }
  out({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: {
        id: 'm1',
        model: 'claude-fake',
        usage: { input_tokens: 10, cache_read_input_tokens: 12000, cache_creation_input_tokens: 500 },
      },
    },
  })
  for (const part of ['先看看', '项目结构'])
    out({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: part } },
    })
  out({
    type: 'assistant',
    message: {
      id: 'm1',
      content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${process.cwd()}/README.md` } }],
    },
  })
  // 任务描述里有 EDIT_AT:<绝对路径>：改一个项目外的文件（P4 项目的文档根这类），界面上那一行的「打开所在文件夹」要能用
  const editAt = /EDIT_AT:(\S+)/.exec(input)?.[1]
  if (editAt)
    out({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          {
            type: 'tool_use',
            id: 't1e',
            name: 'Edit',
            input: { file_path: editAt, old_string: '# x', new_string: '# y' },
          },
        ],
      },
    })
  out({
    type: 'assistant',
    message: {
      id: 'm1',
      content: [
        {
          type: 'tool_use',
          id: 't0',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: '读代码', status: 'completed', activeForm: '读代码中' },
              { content: '写文件', status: 'in_progress', activeForm: '正在写文件' },
            ],
          },
        },
      ],
    },
  })
  out({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 40 } } })
  // NO_OUTPUT：这一轮不留改动（面板看改没改文件决定催不催收尾、叫不叫醒父对话，不测这些的用例用它避开）
  const writes = writesOutput && !input.includes('NO_OUTPUT')
  if (writes) writeFileSync(file, CLI_OUTPUT.claude)
  await editScript(input, session, editAgent(out))
  // 任务里有 COMMIT 时像真的 Agent 一样自己提交一次（测试提交后改动仍然统计在内）；评审这种只读子任务不做
  if (input.includes('COMMIT') && !beganEdit && !isReviewRole()) commitWork()
  if (writes)
    out({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          {
            type: 'tool_use',
            id: 't2',
            name: 'Write',
            input: { file_path: `${process.cwd()}/${file}`, content: 'line1\nline2\n' },
          },
        ],
      },
    })
  // 任务描述里有 ASK_ALWAYS：连着请求改同一个目录里的两个文件（审批卡带 diff、第一次点「一直允许」后第二次自动允许）
  if (input.includes('ASK_ALWAYS') && streamIn) {
    const asked = []
    for (const [n, f] of [
      ['e1', 'src/a.ts'],
      ['e2', 'src/b.ts'],
    ]) {
      out({
        type: 'control_request',
        request_id: n,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Edit',
          input: { file_path: f, old_string: 'const x = 1', new_string: 'const x = 2' },
        },
      })
      for (;;) {
        const m = await globalThis.nextLine()
        if (m.type === 'control_response' && m.response.request_id === n) {
          asked.push(m.response.response)
          break
        }
      }
    }
    if (process.env.FAKE_CLI_LOG) appendFileSync(process.env.FAKE_CLI_LOG + '.ask', JSON.stringify(asked) + '\n')
  }
  // ASK_FILE(<文件>)：只问文件里那几个问题（AskUserQuestion 的 questions），不带审批。界面检查看提问窗口用
  else if (input.includes('ASK_FILE(') && streamIn) {
    if (askFileOf()) await claudeAsk({ questions: JSON.parse(readFileSync(askFileOf(), 'utf8')) })
  }
  // ASK_CMD：逐条请求权限，见 claudeAskCmds
  else if (input.includes('ASK_CMD(')) await claudeAskCmds()
  // 任务描述里有 ASK：先请求确认一条命令，再问一个问题，把面板的回答记下来
  else if (input.includes('ASK') && streamIn) {
    // 照真实 CLI 的行为模拟：bypass 模式少了 --permission-prompt-tool 时不暴露 AskUserQuestion，
    // 提问只能变成文字；跳过确认时审批也不经过面板。回归时 e2e 才能发现提问通道又丢了
    const bypass = args.includes('--dangerously-skip-permissions')
    const canAsk = !bypass || args.includes('--permission-prompt-tool')
    const ask = async (name, toolInput) => {
      const id = randomUUID()
      out({
        type: 'control_request',
        request_id: id,
        request: { subtype: 'can_use_tool', tool_name: name, input: toolInput },
      })
      for (;;) {
        const m = await globalThis.nextLine()
        if (m.type === 'control_response' && m.response.request_id === id) return m.response.response
      }
    }
    const a1 = bypass ? null : await ask('Bash', { command: 'rm -rf build', description: '清理构建目录' })
    const a2 = canAsk
      ? await ask('AskUserQuestion', {
          questions: [
            { question: '用哪个数据库？', header: '数据库', options: [{ label: 'SQLite' }, { label: 'MySQL' }] },
            { question: '要不要加缓存？', header: '缓存', options: [{ label: '加' }, { label: '不加' }] },
          ],
        })
      : null
    if (process.env.FAKE_CLI_LOG)
      appendFileSync(process.env.FAKE_CLI_LOG + '.ask', JSON.stringify([a1, a2].filter(Boolean)) + '\n')
  }
  // 带文件名：不带筛选的 npm test 算整套测试，会先被长命令守卫拦下改走 run_background（ADR 0103），这里要的是一条普通命令
  out({
    type: 'assistant',
    message: {
      id: 'm1',
      content: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'npm test -- a.test.ts' } }],
    },
  })
  // HOOK_MODE：调用 npm test 前照真的 Claude Code 跑工具前钩子（用户钩子、只读守卫在这里拦）
  if (hookMode) claudePreTool('t3', 'Bash', { command: 'npm test -- a.test.ts' })
  // NOPLAN_ACTS：动了手（改文件加两条命令，三处动作）却没列计划就收尾（用户 2026-11-02 报的：删完本地分支说「现在删除远端」就停了）
  if (input.includes('NOPLAN_ACTS') && !input.includes('（收尾自检）'))
    out({
      type: 'assistant',
      message: {
        id: 'm1b',
        content: [{ type: 'tool_use', id: 't3b', name: 'Bash', input: { command: 'git branch -D old' } }],
      },
    })
  out({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: {
        id: 'm2',
        model: 'claude-fake',
        usage: { input_tokens: 20, cache_read_input_tokens: 13000, cache_creation_input_tokens: 0 },
      },
    },
  })
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text', text: '' } } })
  // 按 6 个字一段流式输出，换行也要带上（真的 Claude Code 照样流出换行；丢了换行子任务的「## 总结」标题行认不出）
  for (const part of reply.match(/[\s\S]{1,6}/g))
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: part } } })
  out({
    type: 'assistant',
    uuid: `u-${session}-${input.length}`,
    message: { id: 'm2', content: [{ type: 'text', text: reply }] },
  })
  out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed',
      unifiedWindows: {
        five_hour: { utilization: 0.25, resetsAt: 2000000000 },
        seven_day: { utilization: 0.5, resetsAt: 2000100000 },
      },
    },
  })
  // THRASH：像上下文上限设小时的真 Claude Code 一样报自动压缩抖动、退出码 1；
  // 面板在原会话里续的那一轮（提示里有「分段读取」）照常完成
  if (input.includes('THRASH') && !input.includes('分段读取')) {
    out({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result:
        'Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row',
      session_id: session,
      usage: {},
      total_cost_usd: 0,
    })
    process.exit(1)
  }
  // QUOTA_OUT：模拟额度用完（e2e「额度用完：按备用顺序换模型」）；续接那一轮交的是续接说明、不带这个词，照常完成
  if (input.includes('QUOTA_OUT')) {
    out({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'API Error: 429 insufficient_quota: You exceeded your current quota',
      session_id: session,
      usage: {},
      total_cost_usd: 0,
    })
    process.exit(1)
  }
  // REJECT_CONTENT：干了一半，下一次请求才被接口拒掉（图片太大、内容被审核），和会话里的历史无关。
  // 只看旧会话：开新会话时之前的对话按文字带着，里面也有这个词
  if (input.includes('REJECT_CONTENT') && args.includes('--resume')) {
    badRequest('Content Exists Risk')
    process.exit(1)
  }
  if (fail) {
    out({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: '模拟的失败',
      session_id: session,
      usage: {},
      total_cost_usd: 0,
    })
    process.exit(1)
  }
  const final = hookMode ? claudeHookLoop(reply) : reply
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: final,
    session_id: session,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 30, cache_read_input_tokens: 25000, cache_creation_input_tokens: 500, output_tokens: 120 },
    modelUsage: { sonnet: { contextWindow: 500000 }, 'haiku-small': { contextWindow: 100000 } },
  })
  claudeTurnDone = true
} else if (kind === 'codex' && emptyTurn) {
  // 空回合：只回一句就准备结束（HOOK_MODE 时先跑 Stop 钩子）
  note('item/started', { item: { id: 'a0', type: 'agentMessage', text: '' } })
  note('item/completed', { item: { id: 'a0', type: 'agentMessage', text: reply } })
  if (hookMode) codexHookLoop(reply)
  codexDone('completed')
} else if (kind === 'codex') {
  note('item/reasoning/summaryTextDelta', { itemId: 'r0', delta: '**规划**\n\n先看目录', summaryIndex: 0 })
  note('turn/plan/updated', {
    explanation: null,
    plan: [
      { step: '看目录', status: 'completed' },
      { step: '写文件', status: 'inProgress' },
    ],
  })
  note('item/started', {
    item: { id: 'c0', type: 'commandExecution', command: "bash -lc 'ls -la'", status: 'inProgress' },
  })
  note('item/commandExecution/outputDelta', { itemId: 'c0', delta: 'total 8\n' })
  note('item/commandExecution/outputDelta', { itemId: 'c0', delta: 'README.md\n' })
  note('item/completed', {
    item: {
      id: 'c0',
      type: 'commandExecution',
      command: "bash -lc 'ls -la'",
      exitCode: 0,
      status: 'completed',
      aggregatedOutput: 'total 8\nREADME.md\n',
    },
  })
  await toolRowsTry()
  // ASK_FILE(<文件>)：和 Claude Code 那边同一个写法，照真的 Codex 走 requestUserInput
  if (askFileOf()) {
    const questions = JSON.parse(readFileSync(askFileOf(), 'utf8')).map((q, i) => ({ id: `q${i}`, ...q }))
    const answer = new Promise((resolve) => codexAsks.set(9500, resolve))
    const params = { threadId: session, turnId: 't1', itemId: 'ask-file', questions }
    out({ id: 9500, method: 'item/tool/requestUserInput', params })
    await answer
  }
  // ASK_CMD(["命令", …])：照真的 Codex，命令要越过沙箱时逐条向面板要审批（on-request），回答记进 .ask
  const askCmds = /ASK_CMD\((\[.*?\])\)/.exec(input)?.[1]
  if (askCmds) {
    const got = []
    for (const [i, command] of JSON.parse(askCmds).entries()) {
      const id = 9000 + i
      const answer = new Promise((resolve) => codexAsks.set(id, resolve))
      // 真的 Codex 先报这条命令（item/started）再要审批，编号是同一个；答完补上结果，没批准的 status 是 declined
      const item = { id: `ask${i}`, type: 'commandExecution', command: `bash -lc '${command}'` }
      note('item/started', { item: { ...item, status: 'inProgress' } })
      const params = { threadId: session, turnId: 't1', itemId: item.id, command, reason: '需要越过沙箱' }
      out({ id, method: 'item/commandExecution/requestApproval', params })
      const decision = (await answer)?.decision
      const ran =
        decision === 'accept' ? { status: 'completed', exitCode: 0, aggregatedOutput: '' } : { status: 'declined' }
      note('item/completed', { item: { ...item, ...ran } })
      got.push({ command, decision })
    }
    if (process.env.FAKE_CLI_LOG) appendFileSync(process.env.FAKE_CLI_LOG + '.ask', JSON.stringify(got) + '\n')
  }
  note('turn/diff/updated', { diff: '' })
  note('account/rateLimits/updated', {
    rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 2000000000 }, secondary: null },
  })
  if (writesOutput) {
    writeFileSync(file, CLI_OUTPUT.codex)
    note('item/completed', {
      item: {
        id: 'f0',
        type: 'fileChange',
        changes: [{ path: `${process.cwd()}/${file}`, kind: { type: 'add' }, diff: '+a\n+b\n+c\n' }],
        status: 'completed',
      },
    })
  }
  await editScript(
    input,
    session,
    editAgent((e) => note(e.method, e.params)),
  )
  note('item/started', { item: { id: 'a0', type: 'agentMessage', text: '' } })
  for (const part of reply.match(/.{1,6}/g)) note('item/agentMessage/delta', { itemId: 'a0', delta: part })
  note('item/completed', { item: { id: 'a0', type: 'agentMessage', text: reply } })
  if (hookMode) codexHookLoop(reply)
  // BIG_CONTEXT：上下文占用大的对话（交接摘要的叫醒判定要用）。
  // 面板交回子任务结果的那一轮接的是同一个会话，上下文不会比派子任务那轮小；这里也按大值报，
  // 免得「最后一轮只有一句交回说明」把上下文算小，叫醒已完成的子对话时误判成小上下文
  const big = input.includes('BIG_CONTEXT') || input.includes('你派出的子任务都结束了')
  const usage = {
    totalTokens: big ? 48300 : 24300,
    inputTokens: big ? 48000 : 24000,
    cachedInputTokens: 20000,
    cacheWriteInputTokens: 0,
    outputTokens: 300,
    reasoningOutputTokens: 100,
  }
  note('thread/tokenUsage/updated', { tokenUsage: { total: usage, last: usage, modelContextWindow: 258400 } })
  if (fail) codexDone('failed', '模拟的失败')
  codexDone('completed')
} else {
  const ev = (e) => out({ type: 'event', event: e })
  // 跑一轮：回复内容按当前 input 算（验收结论、dispatch、补充这些都带在里面）。
  // RPC 常驻时同一进程可以接着跑下一轮（面板保活复用）。返回 true 表示进程要退出
  const commandTurn = async () => {
    // NETFAIL：像真的 Command Code 一样连接中途断开，退出码 6；NETDOWN 每次都断（续接也断）
    const downMark = markFile(`netdown-${session}`)
    if (input.includes('NETDOWN')) writeFileSync(downMark, '')
    if (existsSync(downMark) || (input.includes('NETFAIL') && resumeIdx < 0)) {
      process.stderr.write(
        'Note: "fake/flash" routes via Command Code; your providers.json also declares it — use "me/fake/flash" to route there instead.\nError: Unable to connect to the API. Please check your network connection.\nStream connection failed mid-response: terminated\n',
      )
      if (rpcMode) {
        const error = { message: 'Stream connection failed mid-response: terminated' }
        process.stdout.write(
          JSON.stringify({ type: 'event', seq: ++rpcSeq, event: { type: 'run_error', error } }) + '\n',
        )
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: { seq: ++rpcSeq, turnId: 'turn_1', stopReason: 'run_error', error },
          }) + '\n',
        )
      }
      process.exit(6)
    }
    // STALL_ONCE：收下这一轮后一个字都不回，像向模型的请求卡住了（测「CLI 没有响应」）。
    // 面板停掉它、接回会话重开时提示里带上「一直没有回应」，这次照常回复
    if (input.includes('STALL_ONCE') && !input.includes('一直没有回应'))
      await new Promise(() => setInterval(() => {}, 60_000))
    const r = turnReply()
    // 一个字都不回：只报这一轮正常结束，没有正文也没有用量（网关把请求吞掉、带图请求被拒时就是这样）
    if (silentTurn()) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'turn/completed',
          params: { seq: ++rpcSeq, turnId: 'turn_1', stopReason: 'end_turn' },
        }) + '\n',
      )
      return await exitTurn(0)
    }
    // 空回合：只说一句准备语，连工具都不能发（否则零工具不成立，面板的空回合判定永远测不到）
    if (emptyTurn) {
      ev({ type: 'run_start', sessionId: session })
      ev({ type: 'model_request_start' })
      ev({ type: 'message_start' })
      ev({ type: 'message_end', content: [{ type: 'text', text: r }] })
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'turn/completed',
          params: { seq: ++rpcSeq, turnId: 'turn_1', stopReason: 'end_turn' },
        }) + '\n',
      )
      // 和正常一轮一样收尾：RPC 常驻时等面板发下一轮或关 stdin，直接 return 会让面板等不到这一轮结束
      return await exitTurn(0)
    }
    let bad = input.includes('FAIL')
    ev({ type: 'run_start', sessionId: session })
    ev({ type: 'model_request_start' })
    ev({ type: 'message_start' })
    ev({ type: 'thinking_start' })
    ev({ type: 'thinking_delta', delta: '想想先读哪个文件' })
    ev({ type: 'thinking_end', text: '想想先读哪个文件' })
    ev({ type: 'tool_queued', toolCallId: 'c1', toolName: 'read_file', input: { path: 'README.md' } })
    writeFileSync(file, CLI_OUTPUT.commandcode)
    ev({ type: 'tool_queued', toolCallId: 'c2', toolName: 'write_file', input: { path: file, content: 'x\n' } })
    ev({
      type: 'model_request_end',
      model: 'cmd-fake',
      usage: { inputTokens: 9000, outputTokens: 80, cacheReadTokens: 1000, cacheWriteTokens: 0 },
    })
    ev({ type: 'model_request_start' })
    ev({ type: 'message_start' })
    for (const part of r.match(/.{1,6}/g)) ev({ type: 'text_delta', delta: part })
    ev({ type: 'message_end', content: [{ type: 'text', text: r }] })
    // FAKE_WAIT / 打开对话页的预热：像按提示停在 wait_user_message 上一样，等用户下一句再接着输出
    let finalReply = r
    if ((input.includes('FAKE_WAIT') || input.includes('面板预热')) && !bad) {
      const url = panelMcpUrl()
      const call = (id, method, params) =>
        fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        }).then(async (res) => {
          const text = await res.text()
          const data = text.split('\n').filter((l) => l.startsWith('data:'))
          return JSON.parse(data.length ? data[data.length - 1].slice(5).trim() : text)
        })
      await call(1, 'initialize', {})
      const got = (await call(3, 'tools/call', { name: 'wait_user_message' })).result.content[0].text
      if (process.env.FAKE_CLI_LOG)
        appendFileSync(
          process.env.FAKE_CLI_LOG + '.wait',
          JSON.stringify({ kind, got, hint: input.includes('wait_user_message') }) + '\n',
        )
      // 等到的这一句带 FAIL：处理它时出错退出（预热、保活的进程处理用户的话时失败）
      bad = got.includes('FAIL')
      if (!bad && !got.includes('用户已经离开了这个对话')) {
        const text = `\n等到的下一句：${got}`
        ev({ type: 'message_start' })
        for (const part of text.match(/.{1,6}/g)) ev({ type: 'text_delta', delta: part })
        ev({ type: 'message_end', content: [{ type: 'text', text }] })
        finalReply += text
      }
    }
    if (bad) {
      out({
        type: 'result',
        subtype: 'error',
        sessionId: session,
        usage: {},
        durationMs: 1,
        finalText: '',
        error: '模拟的失败',
      })
      return await exitTurn(1)
    }
    out({
      type: 'result',
      subtype: 'success',
      sessionId: session,
      usage: { inputTokens: 10000, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0 },
      durationMs: 10,
      finalText: finalReply,
    })
    return await exitTurn(0)
  }
  // RPC 常驻：一轮结束后面板可能在同一进程里发下一次 turn/start（保活复用），循环到关 stdin
  if (!rpcMode) await commandTurn()
  else for (;;) if (await commandTurn()) break
}
