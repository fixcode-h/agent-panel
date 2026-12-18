import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { t } from '../../shared/i18n.ts'
import { runProcess } from '../exec/process.ts'

/** 冷启动加读配置：正常两三秒；账号要联网核对时会久一点 */
const TIMEOUT_MS = 30_000

/**
 * 不跑对话、只问 Claude Code 一件事：用 stream-json 起一个 -p 进程，stdin 先发 initialize（控制协议要求先握手），
 * 再发要问的那个控制请求（subtype），等到它的 control_response 就结束进程。不发任何消息，不调模型接口，也不留会话记录。
 * 列模型（initialize 回复里的 models）、查账号额度（get_usage）都走这里
 */
export async function claudeControl(
  command: string,
  env: NodeJS.ProcessEnv,
  request: { subtype: string; [k: string]: unknown },
  /** 没等到回复时的报错，例如「Claude Code 没有返回模型列表」 */
  noReply: string,
): Promise<any> {
  const initId = randomUUID()
  const id = request.subtype === 'initialize' ? initId : randomUUID()
  const stop = new AbortController()
  let reply: any
  const line = (rid: string, req: object) =>
    JSON.stringify({ type: 'control_request', request_id: rid, request: req }) + '\n'
  const r = await runProcess({
    command,
    args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    cwd: homedir(),
    env,
    signal: stop.signal,
    timeoutMs: TIMEOUT_MS,
    keepStdinOpen: true,
    onSpawn: (io) => io.write(line(initId, { subtype: 'initialize' }) + (id === initId ? '' : line(id, request))),
    onLine: (text) => {
      if (reply || !text.includes('control_response')) return
      try {
        const m = JSON.parse(text)
        if (m?.type !== 'control_response' || m.response?.request_id !== id) return
        reply = m.response
        stop.abort()
      } catch {
        // 不是合法的 JSON：按没有处理
      }
    },
  })
  if (!reply) {
    if (r.spawnError) throw new Error(r.spawnError)
    const last = r.stderr.trim().split('\n').at(-1)
    throw new Error(r.killed === 'timeout' ? noReply : last || noReply)
  }
  if (reply.subtype !== 'success')
    throw new Error(t('Claude Code 返回错误：{error}', { error: String(reply.error ?? '') }))
  return reply.response
}
