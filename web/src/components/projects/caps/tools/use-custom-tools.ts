import { useCallback, useEffect, useState } from 'react'
import { customToolsContract as C, type ToolList } from '@shared/api-contract/custom-tools'
import type { ToolDraft, ToolScope } from '@shared/custom-tools/schema'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { toast, toastError } from '@/lib/toast'
import { dropUsableTools } from './slash-tools'

/**
 * 自建工具的列表和增删改（ADR 0082）：「技能与 MCP → 工具」页签和图标栏「MCP 工具」页都用（后者不带项目，只有全局的）。
 * 不轮询：保存、删除、复制后自己重读；Agent 存的工具在下次打开页面或点刷新时出现
 */
export function useCustomTools(projectId: string | undefined) {
  const [data, setData] = useState<ToolList>()
  const [error, setError] = useState('')
  const reload = useCallback(() => {
    call(C.list, { query: projectId ? { projectId } : {} })
      .then((r) => {
        setData(r)
        setError('')
      })
      .catch((e: Error) => setError(e.message))
  }, [projectId])
  useEffect(reload, [reload])
  /** 自己改过之后：重读列表，「/」菜单那份缓存也作废 */
  const changed = () => {
    dropUsableTools()
    reload()
  }

  const save = async (scope: ToolScope, tool: ToolDraft, replace: boolean, note = '') => {
    const r = await call(C.save, {
      body: { projectId, scope, tool: tool as ToolDraft & { id: string; name: string }, replace, note, by: '' },
    })
    if (r.untracked) toast.warning(r.untracked)
    changed()
    return r
  }
  /** 停用、重新启用（只有全局的有） */
  const setOff = (id: string, off: boolean) =>
    call(C.setOff, { params: { id }, body: { off } })
      .then(() => {
        toast.success(off ? t('已停用，Agent 不会再用到它') : t('已启用'))
        changed()
      })
      .catch(toastError)
  const remove = (scope: ToolScope, id: string) =>
    call(C.remove, { params: { scope, id }, query: projectId ? { projectId } : {} })
      .then((r) => {
        // info 只在没删成、或删了没记进 P4 时才有：不能当成功提示一闪而过
        if (r.info) toast.warning(r.info)
        else toast.success(t('已删除'))
        changed()
      })
      .catch(toastError)
  const copy = (scope: ToolScope, id: string, to: ToolScope, move: boolean) =>
    call(C.copy, { params: { scope, id }, body: { projectId, to, move } })
      .then((r) => {
        // 全局已有同 id 的一份、而且停用着：存过去仍是停用，移动时项目那份又没了，不说的话工具就悄悄用不了
        if (r.tool?.off) toast.warning(t('全局原来那份停用着，存过去还是停用；要给 Agent 用，打开它那一行的开关'))
        if (r.untracked) toast.warning(r.untracked)
        else if (!r.tool?.off) toast.success(move ? t('已移动') : t('已复制'))
        changed()
      })
      .catch(toastError)
  /** 试运行；projectId 不写就在列表所在的项目里跑（「MCP 工具」页没有项目，由试运行那里选） */
  const run = (body: {
    projectId?: string
    scope?: ToolScope
    id?: string
    draft?: ToolDraft
    args: Record<string, unknown>
    dryRun: boolean
  }) =>
    call(C.run, {
      body: { projectId, ...body, draft: body.draft as (ToolDraft & { id: string }) | undefined },
    })
  return { projectId, data, error, reload, save, setOff, remove, copy, run }
}
export type CustomTools = ReturnType<typeof useCustomTools>
