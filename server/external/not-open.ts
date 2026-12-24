/**
 * 调了清单里没有的工具时回什么（ADR 0114）。Codex 一个会话里的清单从头到尾不变：用户中途取消勾选、关掉插件以后，
 * Agent 照样会按旧清单来调，要说清楚是哪一种、到哪里改
 */
import { PANEL_GROUPS, PANEL_ID } from '../../shared/mounts/panel-groups.ts'
import { toolItemId } from '../../shared/mounts/items.ts'
import { activePlugins } from '../../shared/plugins/index.ts'
import { t } from '../../shared/i18n.ts'
import { outsideName } from './sources/ext-tool.ts'

interface Group {
  item: string
  label: string
}

function groupOf(name: string): Group | undefined {
  const owners = [
    { id: PANEL_ID, groups: PANEL_GROUPS },
    ...activePlugins().map((m) => ({ id: m.id, groups: (m.mount?.tools ?? []).filter((g) => g.via === 'entry') })),
  ]
  for (const o of owners) {
    const g = o.groups.find((x) => x.tools.some((n) => outsideName(n) === name))
    if (g) return { item: toolItemId(o.id, g.id), label: t(g.label) }
  }
  return undefined
}

export function notOpenText(name: string, o: { cliName: string; checked: ReadonlySet<string> }): string {
  const lead = `没有执行：${name} 现在没有对外开放。`
  const g = groupOf(name)
  if (!g) return `${lead}可能是名字不对，或者提供它的插件在面板里关掉了。不要换别的办法绕过，先问用户。`
  if (!o.checked.has(g.item))
    return `${lead}用户要用的话，到面板「设置 → Agent → 挂载到 Agent」给 ${o.cliName} 勾上「${g.label}」。`
  return `${lead}「${g.label}」已经勾上了，多半是当前目录不在面板的项目里、这个项目用不上它（例如不是 P4 工作区），或者提供它的插件没跑起来。`
}
