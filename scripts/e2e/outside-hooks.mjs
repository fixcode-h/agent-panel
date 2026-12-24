/**
 * 照挂载写进各家配置的钩子跑一次，像 Claude Code、Codex 自己那样（ADR 0115）：按事件和工具名挑出要跑的命令，
 * 从标准输入给原生输入，收它打印的回答。命令从真的配置里读，路径、参数、matcher 写错了测得出来。
 * 不经过 Codex 的「点一次信任」：那是它自己的事，由 scripts/real-cli/guard-facts.mjs 用真的 Codex 核对
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { tomlAt } from '../../server/mounts/edit/toml.ts'

/** 配置里写着的钩子：原生事件名 → [{ matcher, hooks: [{ command, timeout }] }]，两家的样子一样 */
export function mountedHooks(cli, { dataDir, homeDir }) {
  const plugin = path.join(dataDir, 'mount', cli, 'agent-panel/hooks/hooks.json')
  if (existsSync(plugin)) return JSON.parse(readFileSync(plugin, 'utf8')).hooks
  const toml = path.join(homeDir, `.${cli}/config.toml`)
  return (existsSync(toml) && tomlAt(readFileSync(toml, 'utf8'), 'hooks')) || {}
}

/**
 * 一个会话的钩子。和真的 CLI 一样，开会话时读一次配置，之后改了配置也不管；
 * env 是开这个会话的终端里的环境变量（跑测试的那个 Agent 自己的不带进来）；
 * fire 触发一次，返回 { ran 跑了几个, out 回的 JSON（没说话是 undefined）, said 补给模型的话, ms 用了多久 }
 */
export function openHooks(cli, { dataDir, homeDir, cwd, session, env = {} }) {
  const outer = Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|AGENT_PANEL|AGENT_PLUGIN)/.test(k))
  const base = { ...Object.fromEntries(outer), HOME: homeDir, USERPROFILE: homeDir, ...env }
  const all = mountedHooks(cli, { dataDir, homeDir })
  let seq = 0
  const run = (command, input, timeout) =>
    new Promise((resolve, reject) => {
      const p = spawn(command, { cwd, env: base, shell: true, stdio: ['pipe', 'pipe', 'inherit'] })
      const late = setTimeout(() => (p.kill('SIGKILL'), reject(new Error(`钩子超过 ${timeout} 秒`))), timeout * 1000)
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.stdin.on('error', () => {}) // 不用管的时候它不读输入就退出
      p.on('error', reject)
      p.on('close', (code) => {
        clearTimeout(late)
        if (code) reject(new Error(`钩子退出码 ${code}：${out}`))
        else resolve(out ? JSON.parse(out) : undefined)
      })
      p.stdin.end(JSON.stringify(input))
    })

  /** tool 是 { name, input }；id 不写就是新的一次调用。more 是这个事件另带的字段 */
  async function fire(event, { tool, id, ...more } = {}) {
    const groups = (all[event] ?? []).filter(
      (g) => !tool || !g.matcher || new RegExp(`^(${g.matcher})$`).test(tool.name),
    )
    const input = {
      session_id: session,
      cwd,
      hook_event_name: event,
      ...(tool && { tool_name: tool.name, tool_input: tool.input, tool_use_id: id ?? `call_${++seq}` }),
      ...more,
    }
    const from = Date.now()
    const outs = []
    for (const h of groups.flatMap((g) => g.hooks)) outs.push(await run(h.command, input, h.timeout))
    const out = outs.find(Boolean)
    return { ran: outs.length, out, said: out?.hookSpecificOutput?.additionalContext ?? '', ms: Date.now() - from }
  }
  return {
    fire,
    /** 工具前问一次，没拦就用 act 真的去做，再走工具后。返回两次说的话合在一起 */
    async use(tool, act = () => {}) {
      const id = `call_${++seq}`
      const before = await fire('PreToolUse', { tool, id })
      if (before.out?.hookSpecificOutput?.permissionDecision === 'deny') return { ...before, denied: true }
      await act()
      const after = await fire('PostToolUse', { tool, id, tool_response: {} })
      return { ...before, said: [before.said, after.said].filter(Boolean).join('\n') }
    },
    stop: (again = false) => fire('Stop', { stop_hook_active: again, last_assistant_message: '改好了' }),
  }
}
