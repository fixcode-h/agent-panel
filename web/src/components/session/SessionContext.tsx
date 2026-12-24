import { useEffect, useMemo, useState } from 'react'
import { useModelName } from '@/lib/model-name'
import { Loader2, Shrink } from 'lucide-react'
import { getCli } from '@shared/clis'
import { contextBreakdown } from '@shared/context-breakdown'
import { autoCompactPct } from '@shared/models/auto-compact'
import { t } from '@shared/i18n'
import type { SessionInfo, Task } from '@shared/schema'
import { cliSettings, runCliSettings } from '@shared/settings'
import { taskInTurn } from '@shared/tasks/resting'
import { api } from '@/lib/api'
import { pickOf, runOfPick } from '@/lib/models/chat-run'
import { fmtTokens } from '@/lib/tasks'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { useData } from '@/lib/data'
import type { ContextBreakdown } from '@shared/context-breakdown'
import { ContextHead, ContextLegend } from './ContextUsage'
import { bigToolResults } from '@shared/context-big-results'
import { sessionUsage } from './session-usage'
import { SessionDisclosure, SessionDisclosureItem } from './SessionCard'

/**
 * 会话栏「上下文」那一块的取数：当前答话的角色、它用的 CLI、对话目录信息和细分。
 * 会话栏和输入框下的上下文小块（会话栏收起时）共用，两处口径一致
 */
export function useSessionContext(task: Task) {
  const { agents, settings } = useData()
  const cur = sessionUsage(task)
  const agent = cur ? agents.find((a) => a.id === cur.agentId) : undefined
  // 下一轮用谁跑，和服务端启动时同一个算法：供应商和档位也会决定用哪个 Agent
  const run = settings ? runOfPick(pickOf(task), agent, settings) : undefined
  const cli = cur?.usage.parts?.cli || run?.cli || task.sessionCli || ''
  const def = getCli(cli)
  const [info, setInfo] = useState<SessionInfo | null>(null)
  // 改动变了（新建了文件）、跑完、换了 CLI 时重读；执行中每秒都在推任务，不能跟着读
  const stamp = task.changes.map((c) => c.path).join('|')
  const ended = task.status !== 'running' || !task.working
  useEffect(() => {
    let alive = true
    api
      .taskSession(task.id, cli)
      .then((x) => alive && setInfo(x))
      .catch(() => alive && setInfo(null))
    return () => {
      alive = false
    }
  }, [task.id, cli, stamp, ended])

  const model = cur?.usage.model ?? ''
  // 和执行时同一处算：没亲手选过百分比、又是 CLI 自家模型时是 0，余量按 CLI 报的画
  let compactPct = 0
  if (settings) {
    // 按这一轮实际的供应商算，不看这个 Agent 自己绑的那家
    const cs = run?.cli === cli ? runCliSettings(settings, run) : cliSettings(settings, cli)
    compactPct = autoCompactPct(def, cs, model, cs.api)
  }
  const data = useMemo(
    () =>
      cur?.usage.window
        ? contextBreakdown({
            used: cur.usage.context,
            window: cur.usage.window,
            base: def?.context,
            parts: cur.usage.parts,
            files: info ?? undefined,
            autoCompactPct: compactPct,
            snapshot: cur.usage.snapshot,
          })
        : null,
    [cur?.usage, def, info, compactPct],
  )
  // 最大的几条工具结果：细分里它们都算在「消息」里，单列出来用户才看得出是谁在占（见 shared/context-big-results.ts）
  const curAgent = cur?.agentId
  const big = useMemo(
    () => (curAgent !== undefined ? bigToolResults(task.messages, curAgent, task.mode !== 'workflow') : []),
    [task.messages, curAgent, task.mode],
  )
  return { cur, agent, cli, def, info, data, big }
}

/** 「最大的工具结果」：可展开的列表，一项是动作和对象、估的 token；悬停看完整对象和字数 */
function BigResults({ big }: { big: ReturnType<typeof useSessionContext>['big'] }) {
  if (!big.length) return null
  return (
    <SessionDisclosure label={t('最大的工具结果')} count={big.length}>
      {big.map((x) => (
        <SessionDisclosureItem
          key={`${x.msg}:${x.i}`}
          name={[x.name, x.label].filter(Boolean).join(' ')}
          value={`~${fmtTokens(x.tokens)}`}
          title={t('{label}\n{n} 字，压缩之前每轮都带着它', { label: x.label, n: x.chars })}
        />
      ))}
    </SessionDisclosure>
  )
}

/**
 * 「压缩会话」能不能点：null 是不放按钮（不是对话、模拟、导入的、还没有会话）。
 * busy 是 Agent 正在回复（含停下等子任务：关了进程子任务也跟着没了）：现有的 CLI 都没法在一轮回复中途压缩（Claude Code、Codex 要等这一轮结束，
 * Pi 的压缩会先把正在写的回复中止掉），所以要等这一轮结束；停在等下一句时可以点，服务端先关掉等着的进程再压缩
 */
export function compactState(task: Task): null | { busy: boolean } {
  if (task.mode === 'workflow' || task.simulated || task.imported) return null
  if (!Object.keys(task.sessions).length && !task.rewind) return null
  return { busy: taskInTurn(task) }
}

/** 细分底部一行（照 Claude Code）：离自动压缩还剩多少，右边是「压缩会话」 */
function CompactFooter({ task, data, onTask }: { task: Task; data: ContextBreakdown; onTask?: (t: Task) => void }) {
  const [sending, setSending] = useState(false)
  const st = compactState(task)
  const free = data.rows.find((r) => r.key === 'free')?.tokens ?? Math.max(0, data.window - data.used)
  // 有自动压缩余量这一块才说「距自动压缩」；没有时（CLI 不自动压缩）只说还剩多少
  const auto = data.rows.some((r) => r.key === 'buffer')
  return (
    <div className="flex items-center gap-2 border-t pt-2.5" data-compact-footer>
      <span className="min-w-0 flex-1 truncate text-xs text-muted">
        {auto ? t('距自动压缩还剩 {n}', { n: fmtTokens(free) }) : t('上下文还剩 {n}', { n: fmtTokens(free) })}
      </span>
      {st && (
        <Button
          size="sm"
          variant="secondary"
          className="h-7 shrink-0 rounded-md px-2 text-xs"
          disabled={st.busy || sending}
          title={st.busy ? t('Agent 正在回复，这一轮结束后才能压缩') : t('让 Agent 把之前的对话压缩成摘要，腾出上下文')}
          onClick={async () => {
            setSending(true)
            try {
              const next = await api.compactTask(task.id)
              onTask?.(next)
            } catch (e) {
              toast.error((e as Error).message)
            } finally {
              setSending(false)
            }
          }}
        >
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Shrink className="h-3.5 w-3.5" />}
          {t('压缩会话')}
        </Button>
      )}
    </div>
  )
}

/** 上下文细分的正文：总占用、分色条、各块明细，最后是压缩那一行（角色、模型、细分来源那行用户要求去掉了：标题行已经写了模型） */
export function SessionContextBody({
  task,
  ctx,
  onTask,
}: {
  task: Task
  ctx: ReturnType<typeof useSessionContext>
  /** 点了压缩后把新的任务状态交回页面；不传就等推送 */
  onTask?: (t: Task) => void
}) {
  const { cur, data } = ctx
  const modelName = useModelName()
  if (!data) return <p className="text-xs text-subtle">{t('Agent 回复后显示上下文占用')}</p>
  return (
    <div className="flex flex-col gap-3">
      <ContextHead data={data} caption={cur?.usage.model && modelName(cur.usage.model, ctx.cli)} />
      <ContextLegend data={data} extra={<BigResults big={ctx.big} />} />
      <CompactFooter task={task} data={data} onTask={onTask} />
    </div>
  )
}
