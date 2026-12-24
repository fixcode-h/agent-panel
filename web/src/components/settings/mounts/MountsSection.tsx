import { t } from '@shared/i18n'
import { RULES_ID } from '@shared/mounts/items'
import { useMounts } from '@/lib/mounts/use-mounts'
import { AgentRows } from './AgentRows'
import { PermTable } from './PermTable'
import { PickTable } from './PickTable'
import { SharedDocEditor } from './SharedDocEditor'

/**
 * 「挂载到 Agent」（ADR 0108、0113）：不经面板启动的 Agent（桌面版 Codex、终端里的 Claude Code）也能用面板的约定、技能和工具。
 * 从上到下四段：挂到哪、挂什么、外面能做什么、约定。内容都在面板自己的目录里，Agent 那边只放一个指过来的入口，卸下就撤掉
 */
export function MountsSection({ onSection }: { onSection: (id: string) => void }) {
  const mounts = useMounts()
  const native = mounts.state?.agents.filter((a) => a.native) ?? []
  return (
    <div className="flex flex-col">
      <p className="text-body leading-relaxed text-subtle">
        {t(
          '在面板外直接打开的 Codex、Claude Code 里，也能用面板的约定、技能和工具。内容都留在面板自己的目录里，那边只放一个指过来的入口；改了勾选，新开的会话就按新的来，卸下就全部撤掉。面板里的对话不受影响。',
        )}
      </p>
      {mounts.state ? (
        <>
          <AgentRows mounts={mounts} />
          <PickTable mounts={mounts} />
          <PermTable mounts={mounts} />
        </>
      ) : mounts.error ? (
        <p className="pt-4 text-body text-warning">{t('读取失败：{error}', { error: mounts.error.message })}</p>
      ) : (
        <p className="pt-4 text-body text-subtle">{t('读取中…')}</p>
      )}
      <SharedDocEditor
        unused={native.length > 0 && native.every((a) => !a.checked.includes(RULES_ID))}
        onGlobalDoc={() => onSection('deploy')}
      />
    </div>
  )
}
