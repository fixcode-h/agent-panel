import { Suspense, useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { useNav } from '@/lib/data'
import { cn } from '@/lib/utils'
import { ListEmpty, ListItem, ListPane } from '@/components/layout/ListPane'
import { BgJobsSidebarStatus } from '@/components/layout/sidebar/BgJobsSidebarStatus'
import { ToolCtx, ToolFrame } from '@/components/tools/frame/ToolFrame'
import { TOOLS, type ToolBadge, type ToolDef } from '@/components/tools/registry'

/**
 * 「小工具」页：左边是工具列表（可拖边调宽，记在本机），右边整块铺满、是选中工具自己的界面（外框用 ToolFrame）。
 * 工具从注册表（web/src/components/tools/registry.tsx）来，加工具不用改这一页。
 */
export function ToolsPage() {
  const { route, go } = useNav()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const list = TOOLS.filter((x) => !q || `${x.label()}${x.desc()}`.toLowerCase().includes(q))
  const tool = TOOLS.find((x) => x.id === route.id) ?? TOOLS[0]

  useEffect(() => {
    if (tool && route.id !== tool.id) go({ page: 'tools', id: tool.id })
    // 地址里没写或写的工具不在了：换成第一个；go 每次渲染都是新的，不放进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [tool?.id, route.id])

  return (
    <>
      <ListPane
        title={t('小工具')}
        count={TOOLS.length}
        onNew={() => {}}
        hideNew
        compact
        resizeKey="tools"
        width={256}
        query={query}
        onQuery={setQuery}
        placeholder={t('搜索工具')}
        // 会话侧栏在这一页让开了，它底部的后台任务那一条跟到这里：下载、部署多半就是从这一页开始的
        footer={<BgJobsSidebarStatus />}
      >
        {!list.length ? (
          <ListEmpty>{t('没有符合的工具。')}</ListEmpty>
        ) : (
          list.map((x) => (
            <ToolRow key={x.id} tool={x} selected={tool?.id === x.id} onClick={() => go({ page: 'tools', id: x.id })} />
          ))
        )}
      </ListPane>
      {tool && (
        <ToolCtx.Provider value={tool}>
          <Suspense
            fallback={
              <ToolFrame>
                <p className="px-4 py-6 text-body text-subtle md:px-5">{t('读取中…')}</p>
              </ToolFrame>
            }
          >
            <tool.Component key={tool.id} />
          </Suspense>
        </ToolCtx.Provider>
      )}
    </>
  )
}

const DOT: Record<ToolBadge['tone'], string> = {
  run: 'bg-run',
  ok: 'bg-success',
  wait: 'bg-warning',
  err: 'bg-danger',
  idle: 'bg-subtle',
}
const noBadge = () => null

/** 列表里一行：有正在进行的事（几个在下、远程桌面通着）时第二行写它，没有就写工具的说明 */
function ToolRow({ tool, selected, onClick }: { tool: ToolDef; selected: boolean; onClick: () => void }) {
  // 注册表是固定的，同一行一直是同一个工具，钩子不会换来换去
  const useBadge = tool.useBadge ?? noBadge
  const badge = useBadge()
  return (
    <ListItem
      compact
      selected={selected}
      onClick={onClick}
      leading={
        <span
          className={cn(
            'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
            selected ? 'bg-accent-soft text-accent-text' : 'bg-sel text-muted',
          )}
        >
          <tool.icon className="h-4 w-4" />
        </span>
      }
      title={tool.label()}
      subtitle={
        badge ? (
          <span className="flex min-w-0 items-center gap-1.5" data-tool-badge={badge.tone}>
            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[badge.tone])} />
            <span className="truncate">{badge.text}</span>
          </span>
        ) : (
          tool.desc()
        )
      }
      monoSubtitle={false}
    />
  )
}
