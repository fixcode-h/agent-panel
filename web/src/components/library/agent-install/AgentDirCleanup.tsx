import { useCallback, useEffect, useState } from 'react'
import { BrushCleaning, Check, Loader2 } from 'lucide-react'
import { agentSkillsContract as K } from '@shared/api-contract/agent-skills'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import type { AgentDirFinding } from '@shared/skills/agent-install'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Modal } from '@/components/ui/modal'
import { Segmented } from '@/components/ui/segmented'
import { call } from '@/lib/api/call'
import { cliColor } from '@/lib/cli-style'
import { toast } from '@/lib/toast'

/**
 * 扫 Agent 目录里面板以前放的技能副本（ADR 0100）。顺带取走「改过的自带技能已换成最新版」的一次性提示：
 * 进「自带 Skill」页时读一次，有就弹一条提示
 */
export function useAgentDirScan() {
  const [findings, setFindings] = useState<AgentDirFinding[]>([])
  const load = useCallback(
    () =>
      call(K.scan)
        .then((d) => {
          setFindings(d.findings)
          if (d.edited.length)
            toast.info(
              t(
                '自带技能现在直接用随面板发布的那份。你以前改过的副本 {names} 放进了 ~/.agent-panel/trash/bundled-skills/，30 天内可以找回。',
                {
                  names: d.edited.join(t('、')),
                },
              ),
              { duration: 15000 },
            )
        })
        // 扫不到只是少一个提示，不打扰用户
        .catch(() => setFindings([])),
    [],
  )
  useEffect(() => {
    void load()
  }, [load])
  return { findings, reload: load }
}

const Dots = ({ ids }: { ids: string[] }) => (
  <span
    className="flex shrink-0 items-center gap-1"
    title={t('会读到它的 Agent：{names}', { names: ids.map((x) => getCli(x)?.name ?? x).join(t('、')) })}
  >
    {ids.map((x) => (
      <span key={x} className="h-1.5 w-1.5 rounded-full" style={{ background: cliColor(x) }} />
    ))}
  </span>
)

function Group({
  title,
  hint,
  count,
  children,
}: {
  title: string
  hint: string
  count: number
  children: React.ReactNode
}) {
  if (!count) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="text-body font-medium">{title}</span>
        <span className="text-caption text-subtle">{count}</span>
      </div>
      <span className="text-caption leading-relaxed text-subtle">{hint}</span>
      <div className="mt-1 flex flex-col divide-y divide-line rounded-lg border border-line">{children}</div>
    </div>
  )
}

/** 一行：名字、会读到它的 Agent、完整路径，左边是勾选框或状态图标，下面可以再挂一块（保留 / 移走） */
function Row({ f, lead, extra }: { f: AgentDirFinding; lead: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 px-3 py-2">
      {lead}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 font-mono text-body text-fg">
          {f.skill}
          <span className="flex-1" />
          <Dots ids={f.readers} />
        </span>
        <span className="font-mono text-caption break-all text-subtle">{f.path}</span>
        {f.level === 'panel-only' && f.group === 'clean' && (
          <span className="text-caption text-warning">
            {t('只能在面板用，留在 Agent 目录里会让 Agent 调不存在的工具')}
          </span>
        )}
        {extra}
      </span>
    </div>
  )
}

/**
 * 「整理 Agent 目录」：以前的面板把技能放进了 Agent 自己的目录（部署页、旧版自带技能页），
 * 现在面板里的对话从 ~/.agent-panel 带技能，这些副本只会在终端里直接用 CLI 时被读到。
 * 没改过的默认移走，改过的默认保留，用户自己装的（插件页「安装到 Claude Code」）转成记账。移走的都进回收站
 */
export function AgentDirCleanupDialog({
  findings,
  onClose,
  onDone,
}: {
  findings: AgentDirFinding[]
  onClose: () => void
  onDone: () => void
}) {
  const clean = findings.filter((f) => f.group === 'clean')
  const changed = findings.filter((f) => f.group === 'changed')
  const mine = findings.filter((f) => f.group === 'mine')
  // 要移走的目录：没改过的默认全勾，改过的默认保留
  const [remove, setRemove] = useState(() => new Set(clean.map((f) => f.path)))
  const [busy, setBusy] = useState(false)
  const toggle = (p: string, on: boolean) =>
    setRemove((s) => {
      const n = new Set(s)
      if (on) n.add(p)
      else n.delete(p)
      return n
    })
  const run = async () => {
    setBusy(true)
    try {
      const r = await call(K.cleanup, { body: { remove: [...remove] } })
      toast.success(
        r.adopted
          ? t('移走了 {n} 个，{m} 个你装的转成了面板记账', { n: r.removed.length, m: r.adopted })
          : t('移走了 {n} 个', { n: r.removed.length }),
      )
      onDone()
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
      wide
      onOpenChange={(o) => !o && onClose()}
      title={t('整理 Agent 目录')}
      footer={
        <>
          <span className="flex-1 text-footnote text-subtle">
            {t('移走的放进 ~/.agent-panel/trash/agent-skills/，30 天内可以恢复')}
          </span>
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button onClick={() => void run()} disabled={busy || (!remove.size && !mine.length)}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BrushCleaning className="h-3.5 w-3.5" />}
            {remove.size ? t('移走 {n} 个', { n: remove.size }) : t('确定')}
          </Button>
        </>
      }
    >
      {!findings.length ? (
        <p className="text-body text-subtle">{t('Agent 目录里没有面板以前放的技能，不用整理。')}</p>
      ) : (
        <>
          <p className="text-footnote leading-relaxed text-muted">
            {t(
              '以前的面板把下面这些技能放进了 Agent 自己的目录，你在终端里直接用 CLI 时会读到它们。面板里的对话已经改成从 ~/.agent-panel 带技能，不需要这些副本。圆点是会读到它的 Agent。',
            )}
          </p>
          <Group title={t('面板放的，没改过')} hint={t('和面板某一版一模一样，默认移走。')} count={clean.length}>
            {clean.map((f) => (
              <Row
                key={f.path}
                f={f}
                lead={
                  <Checkbox
                    className="mt-px"
                    checked={remove.has(f.path)}
                    onChange={(v) => toggle(f.path, v)}
                    ariaLabel={f.skill}
                  />
                }
              />
            ))}
          </Group>
          <Group
            title={t('面板放的，你改过')}
            hint={t('和面板的每一版都不同，默认保留在原处；不要了就选「移走」。')}
            count={changed.length}
          >
            {changed.map((f) => (
              <Row
                key={f.path}
                f={f}
                lead={<span className="h-[18px] w-[18px] shrink-0" />}
                extra={
                  <span className="mt-1">
                    <Segmented
                      size="sm"
                      label={f.skill}
                      value={remove.has(f.path) ? 'remove' : 'keep'}
                      onChange={(v) => toggle(f.path, v === 'remove')}
                      options={[
                        { id: 'keep', label: t('保留') },
                        { id: 'remove', label: t('移走') },
                      ]}
                    />
                  </span>
                }
              />
            ))}
          </Group>
          <Group
            title={t('你自己装到 Agent 的')}
            hint={t(
              '从插件页「安装到 Claude Code」这类入口装的，算你装的：转成面板记账、留在原处，以后在技能详情里更新或卸载。',
            )}
            count={mine.length}
          >
            {mine.map((f) => (
              <Row key={f.path} f={f} lead={<Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />} />
            ))}
          </Group>
        </>
      )}
    </Modal>
  )
}
