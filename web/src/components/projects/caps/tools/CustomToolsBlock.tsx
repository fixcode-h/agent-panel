import { useState } from 'react'
import {
  Copy,
  Hammer,
  MoreHorizontal,
  MoveRight,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { isOff, type ToolEntry, type ToolScope } from '@shared/custom-tools/schema'
import { t } from '@shared/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { CommandEffectBadge } from '@/components/ui/tool-run-result'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { IconButton } from '@/components/ui/icon-button'
import { openMenuAt } from '@/components/ui/item-menu'
import { CapabilityBlockHeader, CapabilityItem, CapabilityItemList } from '@/components/ui/capability-item'
import type { CustomTools } from './use-custom-tools'
import { blankTool } from './blank-tool'
import { ToolEditor } from './ToolEditor'

/** 搜索命中：名字、id、说明、标签 */
export const toolHit = (e: ToolEntry, q: string) => {
  const s = q.trim().toLowerCase()
  if (!s) return true
  const x = e.tool
  return [e.file, x?.id, x?.name, x?.summary, x?.useWhen, ...(x?.tags ?? [])].join(' ').toLowerCase().includes(s)
}

/**
 * 「技能与 MCP」页的「工具」块（ADR 0082）：项目的（文档根/AgentPanel/Tools，团队共用）和全局的（数据目录/tools，只在本机）分两块列。
 * 图标栏「MCP 工具」页也用它（inProject 为 false）：全局工具不属于哪个项目，以前只能随便进一个项目去改，只列全局那一块。
 * 点一行打开编辑抽屉（含试运行）；行尾菜单：试运行、复制 / 移到另一边、停用、删除。
 * 新工具在对话里用 /createtool 让 Agent 做，简单的命令也可以点「新建」自己写
 */
export function CustomToolsBlock({ ct, q, inProject }: { ct: CustomTools; q: string; inProject: boolean }) {
  const [open, setOpen] = useState<{ scope: ToolScope; id: string; tab?: 'try' }>()
  const [creating, setCreating] = useState<ToolScope>()
  const [removing, setRemoving] = useState<ToolEntry>()
  const entries = ct.data?.entries ?? []
  const editing = open && entries.find((e) => e.scope === open.scope && e.tool?.id === open.id)
  const block = (scope: ToolScope) => {
    const list = entries.filter((e) => e.scope === scope && toolHit(e, q))
    const all = entries.filter((e) => e.scope === scope).length
    const dir = scope === 'project' ? ct.data?.projectDir : ct.data?.globalDir
    return (
      <section key={scope} className="flex flex-col gap-3">
        <CapabilityBlockHeader
          title={scope === 'project' ? t('项目的工具') : inProject ? t('全局的工具') : t('自建工具')}
          meta={
            ct.data
              ? scope === 'project'
                ? t('{n} 个 · 跟着文档走，团队共用', { n: all })
                : t('{n} 个 · 只在本机，所有项目可用', { n: all })
              : t('正在读取…')
          }
          action={
            <>
              {(scope === 'project' || !inProject) && (
                <IconButton icon={RefreshCw} size="sm" label={t('重新读取')} onClick={ct.reload} />
              )}
              <Button size="sm" variant="secondary" disabled={!ct.data} onClick={() => setCreating(scope)}>
                <Plus className="h-3.5 w-3.5" />
                {t('新建工具')}
              </Button>
            </>
          }
        />
        {!inProject && (
          <p className="text-footnote leading-relaxed text-subtle">
            {t(
              '把常用的命令做成 Agent 能直接调的工具，所有项目的对话都能用。只给某个项目用的在它的「技能与 MCP」页里，跟着项目走。',
            )}
          </p>
        )}
        {list.length ? (
          <CapabilityItemList footer={dir && <span className="font-mono text-caption text-subtle">{dir}</span>}>
            {list.map((e) => (
              <ToolRow
                key={e.file}
                e={e}
                inProject={inProject}
                onOpen={(tab) => e.tool && setOpen({ scope, id: e.tool.id, tab })}
                onRemove={() => setRemoving(e)}
                ct={ct}
              />
            ))}
          </CapabilityItemList>
        ) : (
          <EmptyPanel size="md">
            {q.trim()
              ? t('没有符合筛选的工具。')
              : scope === 'project'
                ? t(
                    '还没有项目工具。在对话里输入 /createtool <要做的事>，Agent 会读文档和脚本做成工具，存的时候选「项目」。',
                  )
                : t(
                    '还没有全局工具。点「新建工具」自己写一条命令；或者在对话里输入 /createtool <要做的事> 让 Agent 做，存的时候选「全局」。',
                  )}
          </EmptyPanel>
        )}
      </section>
    )
  }
  return (
    <>
      {ct.error && <p className="text-footnote break-all text-danger">{ct.error}</p>}
      {inProject && block('project')}
      {block('global')}
      {editing?.tool && (
        <ToolEditor
          key={`${editing.scope}:${editing.tool.id}`}
          scope={editing.scope}
          tool={editing.tool}
          ct={ct}
          startTab={open?.tab}
          onClose={() => setOpen(undefined)}
        />
      )}
      {creating && <ToolEditor scope={creating} tool={BLANK} ct={ct} creating onClose={() => setCreating(undefined)} />}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        title={t('删除「{name}」？', { name: removing?.tool?.name ?? '' })}
        description={
          removing?.scope === 'project'
            ? t('会从项目的文档目录里删掉这个工具，提交后团队里的人也用不到它。')
            : t('会从这台电脑上删掉这个工具和它的版本记录，没有回收站。只是暂时不用可以停用。')
        }
        onConfirm={async () => {
          const e = removing!
          setRemoving(undefined)
          await ct.remove(e.scope, e.tool!.id)
        }}
      />
    </>
  )
}

/** 新建时的空白工具：同一份对象，编辑抽屉靠它判断有没有填过 */
const BLANK = blankTool()

function ToolRow({
  e,
  inProject,
  onOpen,
  onRemove,
  ct,
}: {
  e: ToolEntry
  inProject: boolean
  onOpen: (tab?: 'try') => void
  onRemove: () => void
  ct: CustomTools
}) {
  const x = e.tool
  if (!x)
    return (
      <CapabilityItem
        icon={TriangleAlert}
        name={e.file.split(/[\\/]/).pop() ?? e.file}
        kind={t('读不进来')}
        description={e.error}
        where={e.file}
      />
    )
  const other: ToolScope = e.scope === 'project' ? 'global' : 'project'
  const otherName = other === 'project' ? t('项目') : t('全局')
  const off = isOff(e)
  const menu = (el: HTMLElement) =>
    openMenuAt(el, [
      { label: t('编辑'), icon: Pencil, onClick: () => onOpen() },
      { label: t('试运行'), icon: Play, onClick: () => onOpen('try') },
      'sep',
      (other === 'global' || inProject) && {
        label: t('复制到{where}', { where: otherName }),
        icon: Copy,
        onClick: () => void ct.copy(e.scope, x.id, other, false),
      },
      (other === 'global' || inProject) && {
        label: t('移到{where}', { where: otherName }),
        icon: MoveRight,
        onClick: () => void ct.copy(e.scope, x.id, other, true),
      },
      'sep',
      e.scope === 'global' && {
        label: off ? t('启用') : t('停用'),
        icon: Power,
        onClick: () => void ct.setOff(x.id, !off),
      },
      { label: t('删除'), icon: Trash2, danger: true, onClick: onRemove },
    ])
  return (
    <div
      role="button"
      tabIndex={0}
      className="group cursor-pointer rounded-lg hover:bg-hover"
      onClick={() => onOpen()}
      onKeyDown={(ev) => ev.key === 'Enter' && onOpen()}
      onContextMenu={(ev) => {
        ev.preventDefault()
        menu(ev.currentTarget)
      }}
    >
      <CapabilityItem
        icon={Hammer}
        name={x.name}
        kind={x.id}
        description={x.useWhen || x.summary}
        where={`v${x.version}${e.last ? ` · ${e.last.ok ? t('上次成功') : t('上次失败')}` : ''}`}
        whereNote={e.shadowed ? t('被项目里同名的工具盖住了') : off ? t('已停用') : undefined}
        muted={e.shadowed || off}
        trailing={
          <>
            {x.role && (
              <Badge tone="accent" title={x.role.paths.join('、') || undefined}>
                {x.role.kind === 'verify' ? t('校验') : t('编译')}
              </Badge>
            )}
            <CommandEffectBadge effect={x.effect} />
            {e.scope === 'global' && (
              // 整行是「打开编辑」的按钮，开关上的点按和回车不能冒上去
              <span className="flex" onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                <Switch
                  checked={!off}
                  onCheckedChange={(on) => void ct.setOff(x.id, !on)}
                  aria-label={t('启用「{name}」', { name: x.name })}
                />
              </span>
            )}
            <IconButton
              icon={MoreHorizontal}
              size="xs"
              label={t('更多操作')}
              onClick={(ev) => {
                ev.stopPropagation()
                menu(ev.currentTarget)
              }}
            />
          </>
        }
      />
    </div>
  )
}
