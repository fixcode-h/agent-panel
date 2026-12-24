import { mcpOutsideRows } from '@shared/mcp-library/outside'
import type { McpEntry } from '@shared/library'
import { myMcpItemId } from '@shared/mounts/items'
import { t } from '@shared/i18n'
import { cliColor } from '@/lib/cli-style'
import { useOpenMounts } from '@/lib/mounts/open'
import type { Mounts } from '@/lib/mounts/use-mounts'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

/**
 * 一个自己的 MCP 服务在面板外给不给用（ADR 0113）：每个能挂的 Agent 一个勾，和「挂载到 Agent」页「我的」里的是同一份勾选。
 * 按项目生效的、只在 Agent 自己配置里的没有这一行（外面分不清是哪个项目，或者本来就在外面用）
 */
export function McpOutside({
  entry,
  mounts,
  nameOf,
}: {
  entry: McpEntry
  mounts: Mounts
  nameOf: (cli: string) => string
}) {
  const openMounts = useOpenMounts()
  const rows = mounts.state && !entry.own ? mcpOutsideRows(mounts.state, entry.name) : []
  // 它自己配置里就有的：内容一样的在这里说一句，不一样的另有黄字提醒（McpTools 的 ScopeNote）
  const own = [
    ...new Set([...(entry.alsoIn ?? []), ...rows.filter((r) => r.blocked === 'taken').map((r) => r.cli)]),
  ].filter((cli) => !entry.ownIn?.includes(cli))
  if (!rows.length && !own.length) return null
  const id = myMcpItemId(entry.name)
  const waiting = rows.filter((r) => r.on && !r.blocked && !r.mounted)
  const names = (clis: string[]) => clis.map(nameOf).join(t('、'))
  return (
    <div data-mcp-outside={entry.name} className="flex min-w-0 flex-1 flex-col gap-1 pt-1.5">
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-footnote text-muted">
          <span title={t('不经面板、直接打开 Agent 时也能用这个工具，面板没开也行')}>{t('外面也用')}</span>
          {rows.map((r) => (
            <Checkbox
              key={r.cli}
              size="sm"
              // 它自己配置里就有一份的画成勾着：外面确实在用，只是不归这里管
              checked={r.on || r.blocked === 'taken'}
              disabled={!!r.blocked}
              ariaLabel={t('在面板外的 {cli} 里也用 {name}', { cli: r.name, name: entry.name })}
              onChange={(on) => mounts.pick(r.cli, { [id]: on })}
              label={
                <span className="flex items-center gap-1.5 text-footnote">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(r.cli) }} />
                  {r.name}
                </span>
              }
            />
          ))}
        </div>
      )}
      {own.length > 0 && (
        <p className="text-footnote text-subtle">
          {t('{names} 自己的配置里也有一份，在外面用的是那一份，面板不动它。', { names: names(own) })}
        </p>
      )}
      {waiting.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-footnote text-subtle">
          {t('{names} 还没挂载，先记着，挂上去才写进它的配置。', {
            names: names(waiting.map((r) => r.cli)),
          })}
          <Button size="sm" variant="link" onClick={() => openMounts(id)}>
            {t('去挂载')}
          </Button>
        </p>
      )}
    </div>
  )
}
