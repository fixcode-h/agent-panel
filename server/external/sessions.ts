/** 面板外的会话（ADR 0114）：一个转接进程不等于一个会话（Codex 默认几个会话共用一个进程），会话号从每次调用里取 */
import type { IncomingHttpHeaders } from 'node:http'
import { externalId } from '../../shared/external/ids.ts'
import { CWD_HEADER, SESSION_HEADER } from '../../shared/external/protocol.ts'
import type { Project } from '../../shared/schema.ts'
import { forgetTask } from '../runtime/task-state.ts'
import { hasRunning } from './jobs.ts'

export interface ExtSession {
  /** ext-<cli>-<会话号>（shared/external/ids.ts），当 taskId 交给工具 */
  id: string
  cli: string
  cliName: string
  cwd: string
  /** 上次认出来的项目，只用来显示 */
  project?: Project
  /** 上次有动静的时间 */
  at: number
}

/** 多久没动静就当会话不在了 */
export const SESSION_IDLE_MS = 2 * 3600_000

const sessions = new Map<string, ExtSession>() // 模块状态：会话，面板重启后下一次调用重新建

/** 请求头里放不了中文，转接程序编过码；解不开的按原样用 */
function headerText(v: string | string[] | undefined): string {
  const s = String(v ?? '')
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 还有作业在跑的不清：插件按会话 id 记着它在改什么 */
function sweep(now: number) {
  for (const s of sessions.values()) {
    if (now - s.at < SESSION_IDLE_MS || hasRunning(s.id)) continue
    sessions.delete(s.id)
    forgetTask(s.id)
  }
}

/**
 * 没有就建一个；2 小时没动静的 forgetTask(id) 并清掉。列清单时可能没有会话号（Codex 的 tools/list 里取不到），
 * 用这条 MCP 连接的号顶着：它只用来列清单，记不到别的会话头上
 */
export function sessionOf(who: { cli: string; cliName: string }, headers: IncomingHttpHeaders): ExtSession {
  const now = Date.now()
  sweep(now)
  const id = externalId(who.cli, headerText(headers[SESSION_HEADER] ?? headers['mcp-session-id'] ?? 'none'))
  const s = sessions.get(id) ?? { id, cli: who.cli, cliName: who.cliName, cwd: '', at: now }
  s.at = now
  s.cwd = headerText(headers[CWD_HEADER]) || s.cwd
  sessions.set(id, s)
  return s
}

export const sessionsOf = (cli: string) => [...sessions.values()].filter((s) => s.cli === cli)
