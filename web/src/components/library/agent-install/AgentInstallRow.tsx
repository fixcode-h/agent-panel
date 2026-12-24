import { useState } from 'react'
import { Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import type { AgentSkillInfo } from '@shared/skills/agent-install'
import { Button } from '@/components/ui/button'
import { cliColor } from '@/lib/cli-style'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { AGENT_STATE_LOOK } from './InstallToAgentDialog'
import { installSkillToAgent, uninstallSkillFromAgent } from './use-agent-skill'

/** 行里地方小，状态只写两三个字 */
const SHORT: Record<string, string> = {
  same: t('最新'),
  old: t('旧版'),
  changed: t('你改过'),
  mounted: t('已挂载'),
}

/**
 * 技能详情里的「装到 Agent」一行：装到了哪些 Agent，各是不是最新，能更新、卸载（ADR 0100）。
 * 只列面板装出去的（账上的）和挂载带过去的（只写「已挂载」，在「挂载到 Agent」里管）；
 * 目录里别人放的同名技能不算，安装弹窗里才提示。
 * 装过以后停用了的 Agent 也列，写明「已停用」：那份副本还在它的目录里，要能卸载
 */
export function AgentInstallRow({
  skill,
  info,
  onChanged,
}: {
  skill: string
  info: AgentSkillInfo | null
  onChanged: () => void
}) {
  const [busy, setBusy] = useState('')
  const rows = (info?.rows ?? []).filter((r) => r.state === 'mounted' || (r.recorded && r.state !== 'missing'))
  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key)
    try {
      await fn()
      toast.success(done)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
      onChanged()
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="text-footnote text-subtle">{t('装到 Agent')}</span>
      {!info ? (
        <span className="text-footnote text-subtle">{t('读取中…')}</span>
      ) : rows.length ? (
        rows.map((r) => {
          const name = getCli(r.agent)?.name ?? r.agent
          const look = AGENT_STATE_LOOK[r.state]
          return (
            <span
              key={r.agent}
              className={cn(
                'inline-flex h-8 items-center gap-2 rounded-lg bg-hover pl-2.5 text-body',
                r.recorded ? 'pr-1' : 'pr-2.5',
              )}
              title={r.state === 'mounted' ? t('挂载时带过去的，在「设置 → Agent → 挂载到 Agent」里管') : r.path}
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(r.agent) }} />
              {name}
              {r.off && <span className="text-caption text-subtle">{t('已停用')}</span>}
              <span
                className={`text-caption ${r.state === 'same' || r.state === 'mounted' ? 'text-subtle' : look.tone}`}
              >
                {SHORT[r.state]}
              </span>
              {/* 已经删掉的自定义 CLI 没有定义，装不进去，只能卸载 */}
              {(r.state === 'old' || r.state === 'changed') &&
                getCli(r.agent) &&
                info?.portability.level !== 'needs-tools' && (
                  <Button
                    variant="ghost"
                    className="h-6 px-1.5 text-caption text-accent-text"
                    disabled={!!busy}
                    // 改过的更新会先把改过的那份挪进回收站，按钮提示里说清楚
                    title={r.state === 'changed' ? t('换成最新版，你改过的那份挪进回收站（30 天内可恢复）') : undefined}
                    onClick={() =>
                      void run(
                        `up:${r.agent}`,
                        () => installSkillToAgent({ skill, agent: r.agent }),
                        t('已更新 {cli} 里的 {name}', { cli: name, name: skill }),
                      )
                    }
                  >
                    {busy === `up:${r.agent}` ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    {t('更新')}
                  </Button>
                )}
              {r.recorded && (
                <Button
                  variant="ghost"
                  className="h-6 px-1.5 text-caption text-danger hover:text-danger"
                  disabled={!!busy}
                  title={t('从 {cli} 的技能目录移走，放进回收站（30 天内可恢复）', { cli: name })}
                  onClick={() =>
                    void run(
                      `rm:${r.agent}`,
                      () => uninstallSkillFromAgent({ skill, agent: r.agent }),
                      t('已从 {cli} 卸载 {name}', { cli: name, name: skill }),
                    )
                  }
                >
                  {busy === `rm:${r.agent}` ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  {t('卸载')}
                </Button>
              )}
            </span>
          )
        })
      ) : (
        <span className="text-footnote text-subtle">{t('没有装到任何 Agent，只在面板里用')}</span>
      )}
    </div>
  )
}
