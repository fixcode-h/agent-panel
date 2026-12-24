/**
 * 「全能」配了弱一点的模型时的一行提醒（shared/parent-modes/model-hint.ts 定什么时候说、说什么），带「改用协调」。
 * 只提示、不拦；新建对话放在输入框下面，对话里换过模型以后放在输入框上方，点掉就不再出现
 */
import { useState } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { findCore } from '@shared/builtin/core'
import { t } from '@shared/i18n'
import { apiModelInfo } from '@shared/models/catalog'
import { parentModelHint } from '@shared/parent-modes/model-hint'
import { bareModel } from '@shared/providers/ref'
import type { Agent } from '@shared/schema'
import { runKeyOf, runModelName } from '@shared/settings'
import { api, type TaskPage } from '@/lib/api'
import { useData } from '@/lib/data'
import { useModelCatalog } from '@/lib/model-catalog'
import { useModelName } from '@/lib/model-name'
import { pickOf, type ChatRun } from '@/lib/models/chat-run'
import { local } from '@/lib/prefs'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useChatRun } from './ChatModelPicker'

/** 这样选要不要提醒：看的是实际要用的那个模型在目录里是哪一档，不看选的是哪一档（高档里放了 Flash 也要说） */
function useWeakHint(role: Agent | undefined, pick: ChatRun) {
  const { settings, agents } = useData()
  const entries = useModelCatalog()?.entries
  const modelName = useModelName()
  const { run, agent } = useChatRun(pick, role)
  const to = findCore(agents, 'orchestrator')
  if (!settings || !role || !to?.enabled || agent.problem || !run.model) return undefined
  const model = runModelName({ ...agent, model: run.model }, settings)
  const info = apiModelInfo(
    model,
    settings.apis.find((a) => a.id === agent.api),
    entries,
  )
  const text = parentModelHint(role, { ...info, label: modelName(bareModel(model), run.cli, agent.api) })
  return text ? { text, key: runKeyOf(agent, settings), to } : undefined
}

/** 新建对话：点掉只管这一次打开的输入框 */
export function NewWeakHint({
  role,
  pick,
  onRole,
}: {
  role: Agent | undefined
  pick: ChatRun
  onRole: (id: string) => void
}) {
  const hint = useWeakHint(role, pick)
  const [closed, setClosed] = useState(false)
  if (!hint || closed) return null
  return <HintRow text={hint.text} onUse={() => onRole(hint.to.id)} onClose={() => setClosed(true)} />
}

const PREF = 'weak-model:'

/**
 * 对话里换了模型以后：打开对话时就在用的那个不说（新建时已经提醒过），换了才说；点掉按对话记住。
 * 按对话 id 挂 key，切对话重新记「打开时用的是谁」
 */
export function FollowWeakHint({ task, onChanged }: { task: TaskPage; onChanged: (t: TaskPage) => void }) {
  const { agents } = useData()
  const hint = useWeakHint(
    agents.find((a) => a.id === task.agentId),
    pickOf(task),
  )
  const [first] = useState(hint?.key ?? '')
  const [closed, setClosed] = useState(() => !!local.get(PREF + task.id))
  const [busy, setBusy] = useState(false)
  if (!hint || closed || hint.key === first) return null
  const use = async () => {
    setBusy(true)
    try {
      onChanged(await api.setTaskRole(task.id, hint.to.id))
      toast.success(t('换成「{name}」了，之前的对话会带过去', { name: hint.to.name }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <HintRow
      className="mx-auto mb-2 w-full max-w-(--content-w) rounded-(--c-card-radius) border border-line bg-(--c-card-bg) px-3 py-1.5 shadow-pop"
      text={hint.text}
      busy={busy}
      onUse={() => void use()}
      onClose={() => {
        local.set(PREF + task.id, '1')
        setClosed(true)
      }}
    />
  )
}

function HintRow({
  text,
  busy,
  className,
  onUse,
  onClose,
}: {
  text: string
  busy?: boolean
  className?: string
  onUse: () => void
  onClose: () => void
}) {
  return (
    <div data-weak-model="" role="status" className={cn('flex items-start gap-2 px-1 text-xs', className)}>
      <TriangleAlert className="mt-1 h-3.5 w-3.5 shrink-0 text-warning" />
      <p className="min-w-0 flex-1 py-0.5 leading-relaxed text-warning">{text}</p>
      <Button size="sm" variant="secondary" className="h-6 shrink-0 px-2 text-xs" disabled={busy} onClick={onUse}>
        {t('改用协调')}
      </Button>
      <IconButton icon={X} size="xs" label={t('知道了')} onClick={onClose} />
    </div>
  )
}
