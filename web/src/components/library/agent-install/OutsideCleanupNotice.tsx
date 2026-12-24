import { useEffect, useState } from 'react'
import { agentSkillsContract as K } from '@shared/api-contract/agent-skills'
import { retiredOnly, type CleanupItem } from '@shared/cli/outside-cleanup'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'

const KIND: Record<CleanupItem['kind'], () => string> = {
  'global-doc': () => t('全局说明'),
  'hook-trust': () => t('钩子信任'),
  'skill-copy': () => t('自带技能的旧副本'),
  'api-provider': () => t('自定义 API 的提供方'),
  'mcp-copy': () => t('MCP 工具'),
  'retired-skill': () => t('已下线的技能'),
}

function resultText(i: CleanupItem) {
  if (i.kind === 'retired-skill') return retiredText(i)
  if (i.kind === 'hook-trust' || i.kind === 'api-provider' || i.kind === 'mcp-copy')
    return t('删掉了面板写的 {n} 条', { n: i.count ?? 1 })
  if (i.result === 'restored') return t('已删掉，换回了你原来的文件')
  if (i.result === 'trashed') return t('你改过，放进了回收站，30 天内可以找回')
  if (i.result === 'kept') return t('你改过，没有动，需要的话自己处理')
  return t('已删掉')
}

function retiredText({ result, into, stale }: CleanupItem) {
  if (result === 'kept')
    return into
      ? t('你改过，没有动；它的内容已经并进「{name}」', { name: into })
      : t('你改过，没有动，需要的话自己处理')
  if (into && stale)
    return t('放进了回收站；内容已经并进「{name}」，那里装着的「{name}」不是最新版，要更新后才有', { name: into })
  return into ? t('换成了「{name}」，旧的放进了回收站', { name: into }) : t('放进了回收站，30 天内可以找回')
}

/**
 * 升级后的一次性提示（ADR 0104）：面板不再往 Agent 自己的目录放东西，旧版本放进去的清了一次。
 * 打开面板时问一次服务端，有没看过的清理结果就弹一条不会自己消失的提示，点「查看」列出每一项；
 * 用户装到 Agent 的技能下线、换成接替的，也走这条提示，说法不同。关掉提示或看完就算看过，不再出现。挂在应用根上，不管用户在哪一页都看得到
 */
export function OutsideCleanupNotice() {
  const [items, setItems] = useState<CleanupItem[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let id: number | string | undefined
    const seen = () => void call(K.cleanupSeen).catch(() => {})
    call(K.cleanupReport)
      .then((d) => {
        if (!d.items.length) return
        setItems(d.items)
        const n = d.items.length
        const text = retiredOnly(d.items)
          ? t('你装到 Agent 的技能里有 {n} 个已经下线', { n })
          : t('面板不再往 Agent 自己的目录放东西，以前放进去的 {n} 项已经清理', { n })
        id = toast.info(text, {
          duration: Infinity,
          action: { label: t('查看'), onClick: () => setOpen(true) },
          onDismiss: seen,
        })
      })
      // 问不到只是少一条提示，下次打开再问
      .catch(() => {})
    return () => {
      if (id !== undefined) toast.dismiss(id)
    }
  }, [])
  if (!open) return null
  const close = () => {
    setOpen(false)
    void call(K.cleanupSeen).catch(() => {})
  }
  return (
    <Modal
      open
      wide
      onOpenChange={(o) => !o && close()}
      title={retiredOnly(items) ? t('装到 Agent 的技能有变动') : t('清理了以前放在 Agent 目录里的内容')}
      footer={
        <>
          <span className="flex-1 text-footnote text-subtle">
            {retiredOnly(items)
              ? t('接替它们的技能在 Skills 页，更新、卸载都在它的详情里')
              : t('现在这些内容只在面板启动 Agent 时带过去，你在终端里直接用 Agent 不受影响')}
          </span>
          <Button onClick={close}>{t('知道了')}</Button>
        </>
      }
    >
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {items.map((i) => (
          <div key={`${i.kind}:${i.path}`} className="flex flex-col gap-0.5 px-3 py-2">
            <span className="flex items-baseline gap-2">
              <span className="text-body text-fg">{KIND[i.kind]()}</span>
              <span className="flex-1" />
              <span className={i.result === 'kept' ? 'text-caption text-warning' : 'text-caption text-subtle'}>
                {resultText(i)}
              </span>
            </span>
            <span className="font-mono text-caption break-all text-subtle">{i.path}</span>
          </div>
        ))}
      </div>
    </Modal>
  )
}
