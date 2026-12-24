import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { MountItem } from '@shared/mounts/items'
import { skillItemId } from '@shared/mounts/items'
import type { MountAgentRow, MountConflict } from '@shared/mounts/schema'
import { t } from '@shared/i18n'
import { blockedFor, touchedProblems } from '@/lib/mounts/view'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Modal } from '@/components/ui/modal'

export type MountAct = 'mount' | 'unmount'

/** 直接做不行、要先让用户看一眼的：会丢手改的内容、和以前装的技能重复、换新会少掉技能 */
export const needsAsking = (row: MountAgentRow, act: MountAct) =>
  touchedProblems(row).length > 0 || (act === 'mount' && (row.conflicts.length > 0 || !!row.lost?.length))

/** 动手之前的确认：换新会少掉的技能能当场勾回来 */
export function MountDialog({
  row,
  act,
  items,
  onConfirm,
  onClose,
}: {
  row: MountAgentRow
  act: MountAct
  items: readonly MountItem[]
  /** force：手改过的那几处也照做；picks：顺手勾回来的条目。返回 true 表示做成了 */
  onConfirm: (a: { force: boolean; picks?: Record<string, boolean> }) => Promise<boolean>
  onClose: () => void
}) {
  const [keep, setKeep] = useState<ReadonlySet<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const touched = touchedProblems(row)
  const legacy = row.status === 'legacy'
  const verb =
    act === 'unmount' ? t('卸下') : legacy ? t('换成新的') : row.status === 'unmounted' ? t('挂载') : t('重新写')
  const title =
    act === 'unmount'
      ? t('从 {name} 卸下？', { name: row.name })
      : legacy
        ? t('{name} 换成新的挂法', { name: row.name })
        : row.status === 'unmounted'
          ? t('挂载到 {name}', { name: row.name })
          : t('重新写进 {name}？', { name: row.name })

  const confirm = async () => {
    setBusy(true)
    const ok = await onConfirm({
      force: touched.length > 0,
      ...(keep.size > 0 && { picks: Object.fromEntries([...keep].map((id) => [id, true])) }),
    })
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal
      open
      size="sm"
      onOpenChange={(o) => !o && onClose()}
      title={title}
      resizeKey={`mount-${act}`}
      footer={
        <>
          <span className="flex-1" />
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button variant={act === 'unmount' ? 'danger' : 'primary'} disabled={busy} onClick={() => void confirm()}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {verb}
          </Button>
        </>
      }
    >
      {touched.length > 0 && (
        <Part text={t('下面这几处被改过，或者不是这个面板写的，继续的话里面的改动会丢。文件里别的内容不动。')}>
          {touched.map((p, i) => (
            <li key={i} className="flex flex-col gap-0.5">
              <span className="font-mono text-footnote break-all">{p.file}</span>
              {p.detail && <span className="font-mono text-caption break-all text-subtle">{p.detail}</span>}
            </li>
          ))}
        </Part>
      )}
      {act === 'mount' && legacy && (
        <p className="text-body leading-relaxed text-muted">
          {t(
            '以前只在它的全局说明里写一段文字，叫它自己去翻技能目录。换成新的以后，技能和工具直接出现在它自己的清单里，点名一个技能打 {call}。',
            { call: row.skillCall.replace('{name}', t('技能名')) },
          )}
        </p>
      )}
      {act === 'mount' && !!row.lost?.length && (
        <Lost row={row} names={row.lost} items={items} keep={keep} onKeep={setKeep} />
      )}
      {act === 'mount' && <Conflicts row={row} />}
    </Modal>
  )
}

function Part({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <p className="text-body leading-relaxed text-muted">{text}</p>
      <ul data-surface="" className="flex flex-col gap-2 rounded-lg bg-sel/40 px-3 py-2.5">
        {children}
      </ul>
    </section>
  )
}

/** 现在能读到、换过去默认不带的技能：能挂的给勾选框，不再对外的只列名字 */
function Lost({
  row,
  names,
  items,
  keep,
  onKeep,
}: {
  row: MountAgentRow
  names: string[]
  items: readonly MountItem[]
  keep: ReadonlySet<string>
  onKeep: (next: ReadonlySet<string>) => void
}) {
  const blocked = blockedFor(items, row)
  const can = names
    .map((n) => items.find((it) => it.id === skillItemId(n)))
    .filter((it): it is MountItem => !!it && !blocked.has(it.id))
  // 它那里有你改过的一份的不算：那份留着，照样读得到（冲突那一段另说）
  const gone = names.filter(
    (n) => !can.some((it) => it.id === skillItemId(n)) && blocked.get(skillItemId(n)) !== 'installed',
  )
  const toggle = (id: string, on: boolean) => {
    const next = new Set(keep)
    if (on) next.add(id)
    else next.delete(id)
    onKeep(next)
  }
  return (
    <>
      {can.length > 0 && (
        <Part text={t('这 {n} 个技能现在能读到，换过去默认不带。还要用的在这里勾上：', { n: can.length })}>
          {can.map((it) => (
            <li key={it.id}>
              <Checkbox
                data-lost={it.name}
                checked={keep.has(it.id)}
                onChange={(v) => toggle(it.id, v)}
                label={<span className="font-mono">{it.name}</span>}
                hint={it.desc}
              />
            </li>
          ))}
        </Part>
      )}
      {gone.length > 0 && (
        <p className="text-footnote leading-relaxed text-subtle">
          {t('这些不再给外面用，换过去以后就没有了：{names}', { names: gone.join(t('、')) })}
        </p>
      )}
    </>
  )
}

/** 以前用「安装到 Agent」装过的同名技能：两份会重复 */
export function Conflicts({ row }: { row: MountAgentRow }) {
  const list = (state: MountConflict['state']) => row.conflicts.filter((c) => c.state === state)
  const same = list('same')
  const changed = list('changed')
  const rows = (cs: MountConflict[]) =>
    cs.map((c) => (
      <li key={c.path} className="flex flex-col gap-0.5">
        <span className="font-mono text-body">{c.skill}</span>
        <span className="font-mono text-caption break-all text-subtle">{c.path}</span>
      </li>
    ))
  return (
    <>
      {same.length > 0 && (
        <Part
          text={t('{name} 里以前单独装过这几个技能，两份会重复。没改过的这几份挂载时移进回收站，30 天内可以恢复：', {
            name: row.name,
          })}
        >
          {rows(same)}
        </Part>
      )}
      {changed.length > 0 && (
        <Part text={t('这几份是你自己放的，或者装上以后改过：留着不动，面板的同名技能就不挂：')}>{rows(changed)}</Part>
      )}
    </>
  )
}
