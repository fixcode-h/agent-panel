import type { BuildOptions, CliDefinition } from '../../../shared/clis.ts'
import { RpcSpec, ruleHolds } from '../../../shared/cli-spec.ts'
import { t } from '../../../shared/i18n.ts'
import { hasPanelHooks } from './hook-trust.ts'
import { parserFor, type CliEvent } from '../parsers.ts'
import { claudeAdapter } from './claude.ts'
import { codexAdapter } from './codex.ts'
import { createRpcSession, type RpcDiagnose, type RpcSession } from './session.ts'
import { createSpecAdapter } from './spec.ts'

export interface RpcRunOptions {
  cwd: string
  input: string
  images?: string[]
  build: BuildOptions
  onEvent: (e: CliEvent) => void
  /** 保活：一轮结束后留住进程等用户下一句（返回下一句，null 表示结束进程） */
  hold?: () => boolean
  next?: () => Promise<string | null>
  /** 模型这一轮已经自己等过下一句了：结束时不再保活 */
  waited?: () => boolean
  /** 超时或进程提前退出时用来补充原因 */
  diagnose?: RpcDiagnose
  /** 等请求回复的超时（默认 REQUEST_TIMEOUT_MS）：环境性失败重试那一轮会放宽 */
  requestTimeoutMs?: number
}

/** 按 CLI 定义里的 rpc 配置选适配器；传输、请求配对和收尾由同一个会话引擎负责 */
export function rpcSessionFor(def: CliDefinition, o: RpcRunOptions): RpcSession {
  const rpc = def.rpc ? RpcSpec.parse(def.rpc) : undefined
  if (!rpc) throw new Error(t('{cli} 没有配置 RPC 协议', { cli: def.name }))
  const parser = parserFor(def.id, o.cwd)
  const adapter =
    rpc.kind === 'codex'
      ? codexAdapter({
          ...o.build,
          cwd: o.cwd,
          input: o.input,
          images: o.images,
          // 这一轮装了面板的钩子、定义说钩子要先信任时，开始前查一遍信任带进去了没有
          trustHooks: !!def.hooks?.trustArgs && hasPanelHooks(o.build.extraArgs ?? []),
        })
      : rpc.kind === 'claude'
        ? claudeAdapter({
            cwd: o.cwd,
            input: o.input,
            images: o.images,
            parse: parser,
            // 定义里的握手（例如快速模式的 apply_flag_settings）：条件按这次启动的参数算，开会话前先发
            controls: rpc.handshake.filter((a) => a.record && ruleHolds(o.build, a.if)).map((a) => a.record!),
          })
        : createSpecAdapter(rpc, {
            parser,
            cwd: o.cwd,
            input: o.input,
            model: o.build.model,
            effort: o.build.effort,
            maxTurns: (o.build.maxTurns ?? rpc.defaultMaxTurns) || undefined,
            resume: o.build.resume,
            fork: !!o.build.fork,
            forkBefore: o.build.fork?.before,
            images: o.images,
            op: o.build.op,
          })
  return createRpcSession({
    adapter,
    cwd: o.cwd,
    input: o.input,
    images: o.images,
    onEvent: o.onEvent,
    hold: o.hold,
    next: o.next,
    waited: o.waited,
    diagnose: o.diagnose,
    requestTimeoutMs: o.requestTimeoutMs,
  })
}
