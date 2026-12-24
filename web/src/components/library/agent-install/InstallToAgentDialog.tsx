import { useEffect, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { skillItemId } from '@shared/mounts/items'
import type { AgentInstallState } from '@shared/skills/agent-install'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { ScopePicker } from '@/components/ui/scope-picker'
import { cliColor } from '@/lib/cli-style'
import { useOpenMounts } from '@/lib/mounts/open'
import { toast } from '@/lib/toast'
import { PortabilityNote } from './portability'
import { installSkillToAgent, useAgentSkill } from './use-agent-skill'

/** 每种状态在选项右边的说法和颜色 */
export const AGENT_STATE_LOOK: Record<AgentInstallState, { label: string; tone: string }> = {
  missing: { label: t('未安装'), tone: 'text-subtle' },
  same: { label: t('已装 · 最新'), tone: 'text-success' },
  old: { label: t('已装 · 旧版'), tone: 'text-warning' },
  changed: { label: t('已装 · 你改过'), tone: 'text-warning' },
  foreign: { label: t('有同名技能，不是面板装的'), tone: 'text-warning' },
  mounted: { label: t('已挂载'), tone: 'text-success' },
}

const nameOf = (id: string) => getCli(id)?.name ?? id

/**
 * 「安装到 Agent」：把一个面板技能复制一份到某个 Agent 自己的技能目录（ADR 0100），给在面板外直接用这个 CLI 时读。
 * 一次只装一个 Agent（共读同一个目录的在选项下写明）；离不开工具的不给单独装（ADR 0104），能连工具一起挂的指到「挂载到 Agent」。只手动装，装出去的面板不自动更新。
 * 技能详情页和插件页（gpt-image 的「自带技能」）都用这一个弹窗
 */
export function InstallToAgentDialog({
  skill,
  onClose,
  onDone,
}: {
  skill: string
  onClose: () => void
  /** 装好了：调用方重读自己的状态 */
  onDone?: () => void
}) {
  const { info, error } = useAgentSkill(skill)
  const [agent, setAgent] = useState('')
  const [busy, setBusy] = useState(false)
  const rows = info?.rows ?? []
  const stateOf = (id: string) => rows.find((r) => r.agent === id)?.state ?? 'missing'
  /** 不用装：已经是最新版，或者挂载已经把它带过去了（再装一份会重复） */
  const settled = (id: string) => ['same', 'mounted'].includes(stateOf(id))
  // 默认选第一个还要装的：都不用装就停在第一个
  useEffect(() => {
    if (!info || agent) return
    setAgent(info.targets.find((a) => !settled(a.id))?.id ?? info.targets[0]?.id ?? '')
    // 只在第一次拿到数据时选默认项，之后是用户自己选的
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [info])

  const openMounts = useOpenMounts()
  /** 离不开工具：单独装过去用不了 */
  const needsTools = info?.portability.level === 'needs-tools'
  const state = stateOf(agent)
  const ready = !!agent && !settled(agent) && !needsTools
  const verb = state === 'old' || state === 'changed' ? t('更新') : t('安装到')

  const install = async () => {
    setBusy(true)
    try {
      const r = await installSkillToAgent({ skill, agent })
      toast.success(t('已装到 {cli}：{dir}', { cli: nameOf(agent), dir: r.dir }))
      onDone?.()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('把 {name} 安装到 Agent', { name: skill })}
      footer={
        <>
          <span className="flex-1 text-footnote text-subtle">
            {state === 'mounted'
              ? t('挂载时已经带过去了，不用再装')
              : needsTools
                ? info.portability.mountable
                  ? t('要连工具一起带过去，到「挂载到 Agent」里勾')
                  : t('只能在面板里用的技能不能装到 Agent')
                : state === 'same'
                  ? t('这个 Agent 里已经是最新版')
                  : ''}
          </span>
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button onClick={() => void install()} disabled={!ready || busy}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {agent ? `${verb} ${nameOf(agent)}` : t('安装')}
          </Button>
        </>
      }
    >
      {error && <p className="text-body text-warning">{t('读取失败：{error}', { error })}</p>}
      {!info && !error && <p className="text-body text-subtle">{t('读取中…')}</p>}
      {info && (
        <>
          <PortabilityNote
            info={info.portability}
            onMount={() => {
              onClose()
              openMounts(skillItemId(skill))
            }}
          />
          {needsTools && <p className="-mt-2 text-footnote text-muted">{t('面板里的对话已经能用它，不用安装。')}</p>}
          <div className="flex flex-col gap-2">
            <span className="text-body font-medium">{t('装到哪个 Agent')}</span>
            {info.targets.length ? (
              <ScopePicker
                stacked
                label={t('装到哪个 Agent')}
                value={agent}
                onChange={setAgent}
                options={info.targets.map((a) => {
                  const st = stateOf(a.id)
                  const row = rows.find((r) => r.agent === a.id)
                  const readers = a.readers.map(nameOf)
                  return {
                    id: a.id,
                    title: a.name,
                    lead: <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(a.id) }} />,
                    aside: <span className={AGENT_STATE_LOOK[st].tone}>{AGENT_STATE_LOOK[st].label}</span>,
                    desc: <span className="font-mono text-caption break-all">{row?.path ?? `${a.path}/${skill}`}</span>,
                    note: [
                      st === 'foreign' || st === 'changed'
                        ? t('装的话先把目录里那份挪进 ~/.agent-panel/trash/，30 天内可以恢复。')
                        : '',
                      readers.length ? t('{names} 也会读这个目录', { names: readers.join(t('、')) }) : '',
                    ]
                      .filter(Boolean)
                      .join(' '),
                  }
                })}
              />
            ) : (
              <p className="text-footnote text-subtle">
                {t('没有能装的 Agent：先在「设置 → Agent」里启用一个有用户级技能目录的 CLI。')}
              </p>
            )}
          </div>
          <p className="text-footnote leading-relaxed text-subtle">
            {t(
              '装进去的是一份副本，给你在面板外直接用这个 CLI 时读。面板里的对话不受影响，照样用随面板发布的那份。装出去的这份归你，面板不会自动更新它；想换成新版或卸载，在技能详情里点。',
            )}
          </p>
        </>
      )}
    </Modal>
  )
}
