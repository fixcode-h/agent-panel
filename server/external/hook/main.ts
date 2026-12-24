/**
 * 自动保护的钩子程序 mount/hook.mjs（ADR 0115）：Claude Code、Codex 改文件、跑命令前后和结束前启动它
 * （node <数据目录>/mount/hook.mjs --agent <cli> --event <面板事件>），它把原生输入交给面板的 /api/external/hook，
 * 面板回什么就原样打印什么。面板没开时自己做最基本的 P4 签出（./offline.ts）。
 *
 * 不管出什么事都退出 0、什么都不打印：CLI 当成没有这个钩子，照常往下走。原因记在 mount/hook.log。
 * 每改一次文件就起一次，所以只引纯函数，不能把 zod、词典打进来
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOUNT_FILES, type EntryFile, type KeyFile } from '../../../shared/external/files.ts'
import { HOOK_HELLO_MS, HOOK_POST_MS, type GuardEvent, type HookPost } from '../../../shared/external/hook.ts'
import { bearerOf, EXTERNAL_PATHS } from '../../../shared/external/protocol.ts'
import { dropFields, fillTpl, skipsNative } from '../../../shared/hooks/native.ts'
import type { GuardId } from '../../../shared/mounts/guards.ts'
import { PANEL_RUN_ENV } from '../../../shared/mcp-library/plugin-entry.ts'
import { findPanel, readKey } from '../bridge/panel.ts'
import { openOffline } from './offline.ts'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1] ?? ''
const CLI = arg('--agent')
const EVENT = arg('--event') as GuardEvent

const LOG_LINES = 200
const LOG_BYTES = 64 * 1024

/** 记一行，只留最近的。写不了就算了：不能因为记日志失败影响用户改文件 */
function note(why: string) {
  const file = path.join(DIR, MOUNT_FILES.hookLog)
  try {
    appendFileSync(file, `${new Date().toISOString()} ${CLI} ${EVENT} ${why.replace(/\s+/g, ' ').slice(0, 500)}\n`)
    const all = readFileSync(file, 'utf8')
    if (all.length > LOG_BYTES) writeFileSync(file, `${all.trimEnd().split('\n').slice(-LOG_LINES).join('\n')}\n`)
  } catch {
    // 目录刚被卸下、磁盘满了
  }
}

async function stdin(): Promise<string> {
  let s = ''
  process.stdin.setEncoding('utf8')
  for await (const d of process.stdin) s += d
  return s
}

/** 面板的回答；不是 JSON、出错、到点都抛错 */
function ask(entry: EntryFile, key: KeyFile, body: HookPost): Promise<Record<string, unknown>> {
  const data = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: entry.port,
        path: EXTERNAL_PATHS.hook,
        method: 'POST',
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(data),
          authorization: bearerOf(key),
        },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (d: string) => (text += d))
        res.on('error', reject)
        res.on('close', () => {
          if (res.statusCode !== 200) return reject(new Error(`面板回了 ${res.statusCode}：${text.slice(0, 200)}`))
          try {
            const x = JSON.parse(text)
            resolve(x && typeof x === 'object' ? x : {})
          } catch {
            reject(new Error('面板的回答没收全'))
          }
        })
      },
    )
    // 从头算起的总时间：req.setTimeout 只管多久没动静
    const timer = setTimeout(() => req.destroy(new Error(`面板超过 ${HOOK_POST_MS / 1000} 秒没回`)), HOOK_POST_MS)
    req.on('error', reject)
    req.on('close', () => clearTimeout(timer))
    req.end(data)
  })
}

/** 解析出错的原话里带着输入的开头，可能是用户的代码、密钥：不能写进日志 */
function parsed(raw: string): Record<string, unknown> {
  let x: unknown
  try {
    x = JSON.parse(raw)
  } catch {
    // 下面一起报
  }
  if (x && typeof x === 'object' && !Array.isArray(x)) return x as Record<string, unknown>
  throw new Error(`CLI 给的输入不是 JSON 对象（${raw.length} 个字符）`)
}

async function main(): Promise<Record<string, unknown>> {
  const raw = await stdin()
  const key = readKey(DIR, CLI)
  // 卸下了、面板更新过了、一个保护都没勾：没有要做的
  if (!key || key === 'newer' || !key.guards.length || !key.hooks) return {}
  // 用户原话、模型回复不出这个进程
  const native = dropFields(parsed(raw), ['prompt', ...key.hooks.dropInput])
  if (skipsNative(key.hooks, native)) return {}
  const { cwdEnv } = key.outside
  const opened = (cwdEnv && process.env[cwdEnv]) || process.cwd()

  const p = await findPanel({ dir: DIR, cli: CLI, waitMs: 0, helloMs: HOOK_HELLO_MS, nudge: async () => {} })
  if (!('down' in p)) return ask(p.entry, p.key, { event: EVENT, cwd: opened, native })

  const signs: GuardId = 'p4-open'
  if (p.down !== 'off' || EVENT !== 'tool.before' || !key.guards.includes(signs)) return {}
  const cwd = typeof native.cwd === 'string' && native.cwd ? native.cwd : opened
  const { deny, context } = await openOffline({ dir: DIR, spec: key.hooks, native, cwd, note })
  if (deny && key.hooks.deny) return fillTpl(key.hooks.deny, { reason: deny }) as Record<string, unknown>
  if (context && key.hooks.context)
    return fillTpl(key.hooks.context, { text: context, event: String(native.hook_event_name ?? '') }) as Record<
      string,
      unknown
    >
  return {}
}

const failed = (e: unknown) => {
  note((e as Error)?.message ?? String(e))
  process.exit(0)
}

// 面板启动的会话有自己的一套钩子（ADR 0049），这里再管一遍就重了
if (!process.env[PANEL_RUN_ENV] && /^[\w-]+$/.test(CLI)) {
  process.on('uncaughtException', failed)
  main().then((out) => {
    // 写完就退，不等事件循环空下来：没收掉的 p4、连接会让 CLI 一直等着这个进程
    if (!Object.keys(out).length) process.exit(0)
    process.stdout.write(JSON.stringify(out), () => process.exit(0))
  }, failed)
}
