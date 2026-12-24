import { useState } from 'react'
import { t } from '@shared/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PickMatrix, type PickCell } from '@/components/ui/pick-matrix'

/** 样例：两个 Agent 两组能力，能真的勾；第二组有一项勾不了，写明原因 */
export function PickMatrixSpecimen() {
  const [on, setOn] = useState<ReadonlySet<string>>(() => new Set(['a:rules', 'a:commit', 'b:rules']))
  const columns = [
    { id: 'a', label: 'Claude Code', color: 'var(--accent)' },
    { id: 'b', label: 'Codex', color: 'var(--subtle)', note: t('没挂载') },
  ]
  const groups = [
    {
      id: 'common',
      name: t('通用'),
      desc: t('任何项目都用得上'),
      rows: [
        { id: 'rules', name: t('通用约定'), tag: t('约定') },
        { id: 'commit', name: 'commit-message', tag: t('技能'), mono: true },
      ],
    },
    {
      id: 'image',
      name: t('出图'),
      rows: [{ id: 'gpt', name: 'gptimage', tag: t('工具'), mono: true, reason: t('插件没开，勾不了') }],
    },
  ]
  const one = (col: string, row: { id: string; reason?: string }): PickCell => ({
    state: on.has(`${col}:${row.id}`) ? 'all' : 'none',
    disabled: !!row.reason,
  })
  const whole = (col: string, rows: { id: string; reason?: string }[]): PickCell => {
    const can = rows.filter((r) => !r.reason)
    const n = can.filter((r) => on.has(`${col}:${r.id}`)).length
    return { state: !n ? 'none' : n === can.length ? 'all' : 'some', disabled: !can.length }
  }
  const slots = {
    a: <span className="text-footnote text-success">{t('已接上')}</span>,
    b: (
      <Button size="sm" variant="secondary" className="text-footnote">
        {t('接上')}
      </Button>
    ),
  }
  return (
    <div className="w-full max-w-xl">
      <PickMatrix
        label={t('分组勾选表')}
        head={t('能力')}
        defaultOpen={['common']}
        columns={columns}
        groups={groups.map((g) => ({
          ...g,
          // 组的末尾可以再接一段不是勾选的行，每列放自己的东西
          more:
            g.id === 'common'
              ? {
                  title: t('一起用的工具'),
                  rows: [{ id: 'more', name: 'EmmyLua', cells: {}, slots }],
                }
              : undefined,
          count: t('{n} 项', { n: g.rows.length }),
          cells: Object.fromEntries(columns.map((c) => [c.id, whole(c.id, g.rows)])),
          rows: g.rows.map((r) => ({
            ...r,
            tag: <Badge>{r.tag}</Badge>,
            muted: 'reason' in r,
            cells: Object.fromEntries(columns.map((c) => [c.id, one(c.id, r)])),
          })),
        }))}
        onPick={(col, ids, v) =>
          setOn((s) => {
            const next = new Set(s)
            for (const id of ids) {
              if (v) next.add(`${col}:${id}`)
              else next.delete(`${col}:${id}`)
            }
            return next
          })
        }
      />
    </div>
  )
}
