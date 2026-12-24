import { ASK_MS } from '@shared/external/limits'
import type { PermRow } from '@shared/external/perms'
import { t } from '@shared/i18n'
import type { PermLevel } from '@shared/mounts/meta'
import { PANEL_ID } from '@shared/mounts/panel-groups'
import type { Mounts } from '@/lib/mounts/use-mounts'
import { usePerms } from '@/lib/mounts/use-perms'
import { permGroups } from '@/lib/mounts/view'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Segmented } from '@/components/ui/segmented'
import { Group } from '../parts'
import { PERM_LEVEL } from './mount-text'

const LEVELS: readonly PermLevel[] = ['allow', 'ask', 'deny']

/**
 * 「外面能做什么」（ADR 0114）：外面的 Agent 用面板的工具做每一类事时，直接做、先问用户还是不许。
 * 行由插件的清单声明，这里只列用得上的；一行都没有时整段不显示
 */
export function PermTable({ mounts }: { mounts: Mounts }) {
  const perms = usePerms()
  const agents = mounts.state?.agents ?? []
  const groups = permGroups(perms.rows ?? [], agents)
  if (!perms.rows && perms.error)
    return (
      <Group title={t('外面能做什么')} plain>
        <p className="pl-1 text-footnote text-warning">{t('读取失败：{error}', { error: perms.error.message })}</p>
      </Group>
    )
  if (!groups.length) return null
  const names = agents.filter((a) => a.native && a.status !== 'unmounted').map((a) => a.name)
  const fromPlugin = groups.some((g) => g.rows.some((r) => !r.id.startsWith(`${PANEL_ID}.`)))
  return (
    <Group title={t('外面能做什么')} plain>
      <p className="pb-2.5 pl-1 text-footnote leading-relaxed text-subtle">
        {t(
          '外面的 Agent 用上面勾着的工具时，每一类事是直接做、先问你，还是不许，几个 Agent 共用这一张表。它防的是误操作：能跑命令行的 Agent 绕得过去，真要限制它，用它自己的权限和沙箱。',
        )}
      </p>
      <Card className="flex flex-col divide-y overflow-hidden">
        {groups.map((g) => (
          <section key={g.from} className="flex flex-col divide-y">
            <h4 className="bg-sel/40 px-4 py-1.5 text-footnote text-subtle">{g.from}</h4>
            <ul className="flex flex-col divide-y">
              {g.rows.map((r) => (
                <Row key={r.id} row={r} onSet={(level) => perms.set(r, level)} />
              ))}
            </ul>
          </section>
        ))}
      </Card>
      <p className="pt-2.5 pl-1 text-footnote leading-relaxed text-subtle">
        {t('要问的时候会在 {agents} 自己的窗口里弹，最多等 {n} 秒，没点就不执行。', {
          agents: names.join(t(' 或 ')),
          n: ASK_MS / 1000,
        })}
        {fromPlugin && t('插件自己的页面给某个项目设得更严的（例如 UE 页的权限），按更严的来。')}
      </p>
    </Group>
  )
}

function Row({ row, onSet }: { row: PermRow; onSet: (level: PermLevel) => void }) {
  return (
    <li data-perm={row.id} data-level={row.level} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <span className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span className="text-body">{row.label}</span>
        {row.desc && <span className="text-footnote leading-relaxed text-subtle">{row.desc}</span>}
      </span>
      <span className="ml-auto flex items-center gap-3 text-footnote">
        {row.level !== row.default && (
          <Button
            size="sm"
            variant="link"
            tone="muted"
            title={t('默认是「{level}」', { level: PERM_LEVEL[row.default]() })}
            onClick={() => onSet(row.default)}
          >
            {t('恢复默认')}
          </Button>
        )}
        <Segmented
          size="sm"
          label={row.label}
          value={row.level}
          onChange={onSet}
          options={LEVELS.map((id) => ({ id, label: PERM_LEVEL[id]() }))}
        />
      </span>
    </li>
  )
}
