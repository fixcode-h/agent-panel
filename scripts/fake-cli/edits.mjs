/**
 * 假 CLI 照真的 Claude Code / Codex 改文件：先问「工具前」钩子，被拒绝就不动手；放行了再写盘，写完跑「工具后」钩子。
 * 只读的文件写不动（P4 没签出的文件就是这样；测试常用 root 跑，系统不拦，这里自己判断）。
 *
 * 任务里写 EDITS(<文件>)，文件是 JSON：{ "steps": [步骤…], "merge": [步骤…] }，步骤一条一个：
 *   { "file": "相对路径", "text": "写进去的全文" }                   Claude Code 用 Edit / Write，Codex 用 apply_patch
 *   { "file": "相对路径", "base64": "…" }                           同上，按字节写（别的编码、二进制）
 *   { "patch": [{ "file", "text" }, { "file", "to", "text" }, { "file", "delete": true }] }
 *                                                                 Codex 的一个补丁：一次改好几个，带改名和删除
 *   { "run": "命令" }                                              Bash，非零退出码照样往下走
 *   { "panel": "面板工具名", "args": {…} }                          直接调面板的工具
 * steps 在这一轮里做；merge 留到评审通过、请父对话收尾之前做（SUBMIT_MERGE 那条流程，例如 P4 先分 changelist）。
 * 同一份清单只做一次（读完就改名）：父对话收到的信里带着子对话的标题，标记会跟着再出现。
 * 每一步的结果记进 <FAKE_CLI_LOG>.did：{ script, kind, file | patch | run | panel, deny, error, notes, output }，
 * script 是清单的文件名，notes 是钩子补给模型的话
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

const LOG = process.env.FAKE_CLI_LOG
let calls = 0

const signed = (s, sign) => s.split('\n').map((l) => sign + l)

/** 补丁里的一个文件：新建、改（可以带改名）、删除 */
function patchLines({ file, to, text, old, delete: gone }) {
  if (gone) return [`*** Delete File: ${file}`]
  if (old === null) return [`*** Add File: ${file}`, ...signed(text, '+')]
  const head = [`*** Update File: ${file}`, ...(to ? [`*** Move to: ${to}`] : [])]
  return text === undefined ? head : [...head, '@@', ...signed(old, '-'), ...signed(text, '+')]
}

/** 真 CLI 的工具名和参数：Codex 改文件只有一个 apply_patch，路径写在补丁头里 */
function editCall(kind, changes) {
  if (kind === 'codex') {
    const command = ['*** Begin Patch', ...changes.flatMap(patchLines), '*** End Patch'].join('\n')
    return { name: 'apply_patch', input: { command } }
  }
  const [{ file, text, old }] = changes
  const file_path = path.resolve(file)
  return old === null
    ? { name: 'Write', input: { file_path, content: text } }
    : { name: 'Edit', input: { file_path, old_string: old, new_string: text } }
}

function writeChange({ file, to, text, base64, delete: gone }) {
  const at = to ?? file
  for (const f of [file, at])
    if (existsSync(f) && !(statSync(f).mode & 0o200)) return `EACCES: permission denied, open '${path.resolve(f)}'`
  if (gone) return (rmSync(file), '')
  mkdirSync(path.dirname(at), { recursive: true })
  if (to) renameSync(file, to)
  if (base64 !== undefined) writeFileSync(at, Buffer.from(base64, 'base64'))
  else if (text !== undefined) writeFileSync(at, text)
  return ''
}

/** 一次调用报给面板的事件：没带 done 是刚开始，带了是结果 */
function claudeEvents({ id, name, input }, done) {
  if (!done)
    return [{ type: 'assistant', message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] } }]
  const content = [{ type: 'tool_result', tool_use_id: id, content: done.text, is_error: done.failed }]
  return [{ type: 'user', message: { role: 'user', content } }]
}
function codexEvents({ id, changes, run }, done) {
  const status = !done ? 'inProgress' : done.failed ? 'failed' : 'completed'
  const change = ({ file, to, text, old, delete: gone }) => {
    const plus = gone || text === undefined ? [] : signed(text, '+')
    const diff = [...(old === null || (!gone && text === undefined) ? [] : signed(old, '-')), ...plus]
    const type = gone ? 'delete' : old === null ? 'add' : 'update'
    const kind = { type, ...(type === 'update' && { move_path: to ? path.resolve(to) : null }) }
    return { path: path.resolve(file), kind, diff: diff.map((l) => l + '\n').join('') }
  }
  const item = changes.length
    ? { id, type: 'fileChange', changes: changes.map(change), status }
    : {
        id,
        type: 'commandExecution',
        command: run,
        status,
        ...(done && { exitCode: done.failed ? 1 : 0, aggregatedOutput: done.text }),
      }
  return [{ method: done ? 'item/completed' : 'item/started', params: { item } }]
}

/**
 * agent：{ kind, hook(事件名, 输入) → 钩子打印的 JSON 或 null, panel(工具名, 参数), emit?(输出事件) }
 * emit 把这次调用报给面板（工具行、改动统计）；收尾之前那几步还没开始输出，不报
 */
async function runSteps(script, steps, agent) {
  for (const s of steps) {
    // 同一个进程接着跑下一轮时编号也不能重复
    const id = `edit-${process.pid}-${++calls}`
    const what = ['file', 'patch', 'run', 'panel'].find((k) => s[k])
    const did = { script, kind: agent.kind, [what]: s[what] }
    if (s.panel) {
      const r = await agent.panel(s.panel, s.args ?? {})
      Object.assign(did, { output: r?.content?.[0]?.text ?? '', error: r?.isError ? '出错' : '' })
    } else {
      const changes = (s.patch ?? (s.file ? [s] : [])).map((c) => ({
        ...c,
        text: c.base64 === undefined ? c.text : Buffer.from(c.base64, 'base64').toString('utf8'),
        old: existsSync(c.file) ? readFileSync(c.file, 'utf8') : null,
      }))
      const { name, input } = changes.length
        ? editCall(agent.kind, changes)
        : { name: 'Bash', input: { command: s.run } }
      const use = { id, name, input, changes, run: s.run }
      const base = { tool_name: name, tool_input: input, tool_use_id: id }
      const report = agent.emit && (agent.kind === 'codex' ? codexEvents : claudeEvents)
      for (const e of report?.(use) ?? []) agent.emit(e)
      const before = agent.hook('PreToolUse', { hook_event_name: 'PreToolUse', ...base })?.hookSpecificOutput
      did.notes = [before?.additionalContext].filter(Boolean)
      if (before?.permissionDecision === 'deny') did.deny = String(before.permissionDecisionReason ?? '')
      else {
        if (changes.length) did.error = changes.map(writeChange).find(Boolean) ?? ''
        else {
          const r = spawnSync(s.run, { shell: true, encoding: 'utf8', timeout: 60_000 })
          did.output = `${r.stdout}${r.stderr}`
          if (r.status) did.error = `退出码 ${r.status}`
        }
        // Claude Code 失败时跑的是 PostToolUseFailure；Codex 不分
        const failed = did.error && agent.kind === 'claude'
        const event = failed ? 'PostToolUseFailure' : 'PostToolUse'
        const result = failed ? { error: did.output || did.error } : { tool_response: did.output ?? 'ok' }
        const after = agent.hook(event, { hook_event_name: event, ...base, ...result })
        if (after?.hookSpecificOutput?.additionalContext) did.notes.push(after.hookSpecificOutput.additionalContext)
      }
      const said = {
        text: [did.deny || did.error, did.output].filter(Boolean).join('\n') || 'ok',
        failed: !!(did.deny || did.error),
      }
      for (const e of report?.(use, said) ?? []) agent.emit(e)
    }
    if (LOG) appendFileSync(`${LOG}.did`, JSON.stringify(did) + '\n')
  }
}

/** 收尾之前要做的几步存在哪：评审回来那一轮 input 里不再带用户原话，按会话记一笔 */
const laterFile = (session) => `${LOG}.later-${session}`

/** 任务里有 EDITS(<文件>) 就照做，返回做没做 */
export async function editScript(input, session, agent) {
  const file = /EDITS\(([^)]+)\)/.exec(input)?.[1]
  if (!file || !existsSync(file)) return false
  renameSync(file, `${file}.done`)
  const { steps = [], merge } = JSON.parse(readFileSync(`${file}.done`, 'utf8'))
  const script = path.basename(file)
  if (merge) writeFileSync(laterFile(session), JSON.stringify({ script, steps: merge }))
  await runSteps(script, steps, agent)
  return true
}

/** 请父对话收尾之前：做掉留着的那几步。没有留的返回 false */
export async function editsBeforeMerge(session, agent) {
  const file = laterFile(session)
  if (!existsSync(file)) return false
  const { script, steps } = JSON.parse(readFileSync(file, 'utf8'))
  rmSync(file)
  await runSteps(script, steps, agent)
  return true
}
