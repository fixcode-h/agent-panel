/**
 * 按 id 跑一个存好的自建工具（ADR 0082、0114），面板对话（./agent.ts）和面板外的 Agent（server/external/sources/panel.ts）
 * 共用：找工具 → 用户停用了没有 → 拼好命令 → 守卫 → 要确认的先问 → 执行或交给后台 → 记一笔最近运行。
 * 只有怎么问用户、有没有守卫和后台不一样，由调用方给
 */
import {
  INLINE_MAX_SEC,
  isOff,
  type CustomTool,
  type ToolEntry,
  type ToolScope,
} from '../../shared/custom-tools/schema.ts'
import { needsConfirm, showValue } from '../../shared/custom-tools/expand.ts'
import { runText } from '../../shared/custom-tools/text.ts'
import type { CustomToolCallCtx } from '../../shared/host/custom-tools.ts'
import { t } from '../../shared/i18n.ts'
import { execute, prepare, type Prepared } from './run.ts'
import { findTool, noteRun } from './store.ts'

export interface CustomToolsWhere {
  projectId?: string
  projectRoot?: string
  workDir?: string
  docRoot?: string
}

export type RunReply = { text: string; error?: boolean }
export type RunScope = ToolScope | 'draft'

export interface RunHow extends CustomToolCallCtx {
  where: CustomToolsWhere
  /** 命令已经拼好、参数是对的才问；没放行时 info 是回给 Agent 的话 */
  confirm: (tool: CustomTool, scope: RunScope, p: Prepared) => Promise<{ allow: boolean; info: string }>
  /** 真的跑了、在这里等到了结果时回调 */
  onResult?: (ok: boolean, text: string) => void
}

export const failed = (text: string): RunReply => ({ text, error: true })

/** 找得到、用户也没停用的；不行时 error 是回给 Agent 的话 */
export async function findUsable(
  projectId: string | undefined,
  id: string | undefined,
): Promise<{ entry: ToolEntry & { tool: CustomTool } } | { error: string }> {
  if (!id) return { error: '要写 id：先用 action=list 看有哪些工具' }
  const e = await findTool(projectId, id)
  if (!e?.tool) return { error: `没有 id 为 ${id} 的自建工具。用 action=list 看有哪些` }
  // 这一轮开始后才停用的，清单里还有它：也拦下，说清是用户关的
  if (isOff(e))
    return {
      error: `用户停用了自建工具 ${id}「${e.tool.name}」，没有执行。换别的办法做；非它不可就告诉用户到「MCP 工具」页重新启用。`,
    }
  return { entry: { ...e, tool: e.tool } }
}

export async function runSaved(id: string | undefined, args: Record<string, unknown> | undefined, how: RunHow) {
  const found = await findUsable(how.where.projectId, id)
  return 'error' in found ? failed(found.error) : runTool(found.entry.tool, found.entry.scope, args, how)
}

/** 跑一次（存好的或草稿）：守卫、确认、签出、执行或交给后台 */
export async function runTool(
  tool: CustomTool,
  scope: RunScope,
  args: Record<string, unknown> | undefined,
  how: RunHow,
): Promise<RunReply> {
  const { where } = how
  const p = await prepare(tool, args, { ...where, scope })
  // 参数不对先说：不能白问用户一次
  if (p.error) return failed(`参数不对，没有执行：${p.error}`)
  const why = how.guard ? await how.guard(p.line) : ''
  if (why) return failed(`面板的守卫拦下了这条命令，没有执行：${why}`)
  if (needsConfirm(tool, scope === 'draft')) {
    const ok = await how.confirm(tool, scope, p)
    if (!ok.allow) return failed(ok.info)
  }
  const long =
    tool.run.background === 'always' || (tool.run.background === 'auto' && tool.run.timeoutSec > INLINE_MAX_SEC)
  if (long && how.background) {
    const r = await how.background({
      command: p.line,
      name: `${tool.name}（自建工具）`,
      cwd: p.cwd,
      timeoutMinutes: Math.max(1, Math.ceil(tool.run.timeoutSec / 60)),
      // 跑完也记一笔：「最近一次运行」和插件订阅的「项目工具跑完」（Lua 编译后通知 GameTest）以前漏掉交给后台的这几次
      onEnd:
        scope === 'draft'
          ? undefined
          : (e) => noteRun(scope, tool.id, where.projectId, { at: new Date().toISOString(), ...e }),
    })
    return r.ok ? { text: `${tool.name} 跑得久，已交给后台命令：${r.info}` } : failed(r.info)
  }
  const { result } = await execute(tool, p, { projectRoot: where.workDir || where.projectRoot, signal: how.signal })
  if (scope !== 'draft')
    noteRun(scope, tool.id, where.projectId, {
      at: new Date().toISOString(),
      ok: result.ok,
      ms: result.ms,
      summary: result.errors[0]?.msg ?? result.tail.at(-1) ?? '',
    })
  const text = runText(tool, result)
  how.onResult?.(result.ok, text)
  return result.ok ? { text } : failed(text)
}

/** 请用户确认时给他看的：真正要跑的命令、参数、在哪跑、会改什么 */
export function confirmDetail(tool: CustomTool, p: Prepared): string {
  const params = Object.entries(p.values)
    .map(([k, v]) => `${tool.params.find((x) => x.name === k)?.label || k}：${showValue(v)}`)
    .join('，')
  return [
    t('实际会跑的命令：\n{line}', { line: p.line }),
    params && t('参数：{params}', { params }),
    t('在 {cwd} 里跑，限时 {sec} 秒', { cwd: p.cwd, sec: tool.run.timeoutSec }),
    tool.writes.length ? t('会改（P4 项目先签出）：{files}', { files: tool.writes.join('、') }) : '',
    tool.effect === 'external' ? t('这个工具会影响外部（提交、上传、发消息这类）。') : '',
  ]
    .filter(Boolean)
    .join('\n')
}
