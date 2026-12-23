import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { PluginSource } from '@shared/plugins/types'
import { ConfirmDialog } from '@/components/ui/dialog'
import { toast } from '@/lib/toast'
import { pluginApi, type KeptItem, type RemovalPreview } from './api'
import { loadPlugins } from './registry'

/** 关掉、删除后留下的副本（改过的、还在用的） */
export function KeptList({ kept }: { kept: KeptItem[] }) {
  if (!kept.length) return null
  return (
    <ul className="mt-1 flex flex-col gap-0.5 text-xs text-subtle">
      {kept.map((k) => (
        <li key={k.id}>
          {k.kind === 'workflow' ? t('工作流') : t('角色')}「{k.name}」：{k.why}
        </li>
      ))}
    </ul>
  )
}

/** 关掉、删除前读一遍会清掉和留下哪些副本；读不到当作没有 */
export const loadRemoval = (id: string): Promise<RemovalPreview> =>
  pluginApi.removal(id).catch(() => ({ workflows: [], agents: [], kept: [] }))

/** 关掉、删除确认框里的一段：会清掉哪些角色和工作流副本、哪些留下 */
export function RemovalSummary({ preview: p }: { preview?: RemovalPreview }) {
  if (!p) return <span className="text-subtle">{t('正在统计会清掉的内容…')}</span>
  return (
    <div className="flex flex-col gap-1">
      {p.workflows.length + p.agents.length ? (
        <span>
          {t('会删掉没改过、没人用的副本（先备份）：{list}', {
            list: [...p.workflows, ...p.agents].join(t('、')),
          })}
        </span>
      ) : (
        <span>{t('本机没有要清掉的角色和工作流副本。')}</span>
      )}
      {!!p.kept.length && <span>{t('下面这些会保留：')}</span>}
      <KeptList kept={p.kept} />
    </div>
  )
}

/**
 * 删除插件的确认框：正常的卡片和没加载起来的卡片（BrokenCard）用同一个，写明永久删掉哪几样。
 * 插件数据没有回收站（UI 设计的设计稿全在里面），以前没加载起来的插件点一下就直接删了，所以两边都必须先过这里
 */
export function RemovePluginDialog({
  id,
  name,
  source,
  hint,
  open,
  onClose,
}: {
  id: string
  name: string
  source?: PluginSource
  /** 写在最前面的一句，例如「想恢复它不用删」 */
  hint?: string
  open: boolean
  onClose: () => void
}) {
  const [preview, setPreview] = useState<RemovalPreview>()
  useEffect(() => {
    if (!open) return
    setPreview(undefined)
    let live = true
    void loadRemoval(id).then((p) => live && setPreview(p))
    return () => {
      live = false
    }
  }, [open, id])
  const remove = async () => {
    try {
      const r = await pluginApi.remove(id)
      await loadPlugins()
      toast.success(
        r.kept.length
          ? t('已删除插件 {name}，保留了 {n} 个改过或在用的副本', { name, n: r.kept.length })
          : t('已删除插件 {name}', { name }),
      )
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t('删除插件「{name}」？', { name })}
      description={
        <div className="flex flex-col gap-2">
          {hint && <span>{hint}</span>}
          <span>{t('会永久删掉下面这些，没有回收站：')}</span>
          <ul className="flex list-disc flex-col gap-0.5 pl-5">
            <li>{t('插件自己的数据：在插件里做的东西都在这里，例如 UI 设计的设计稿')}</li>
            <li>{t('它的参数，和存在本机的令牌、密钥')}</li>
            <li>
              {source?.kind === 'dir'
                ? t('到本机目录的链接（{dir} 里的文件不动）', { dir: source.ref })
                : t('插件包，连同留着退回用的上一版')}
            </li>
          </ul>
          <span>
            {source?.kind === 'dir'
              ? t('以后可以重新链接，但删掉的数据找不回来。面板的其他功能不受影响。')
              : t('插件以后可以重新安装，但删掉的数据找不回来。面板的其他功能不受影响。')}
          </span>
          <RemovalSummary preview={preview} />
        </div>
      }
      onConfirm={async () => {
        onClose()
        await remove()
      }}
    />
  )
}
