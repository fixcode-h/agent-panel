import { useState } from 'react'
import { ArrowRightToLine, Copy, Loader2, Lock } from 'lucide-react'
import { ALL_AGENTS } from '@shared/commands'
import type { LibraryItem } from '@shared/library'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'

/**
 * 技能 / 命令详情页里「这一份在哪」的两块（ADR 0104 三期）：面板里的那份能改，各 Agent 自己目录里的只读。
 * CopyWhere 是头部那一行（同名有几份时切换看哪一份、路径）；AgentCopyNotice 是只读那份上的说明和「移到面板 / 复制到面板」
 */
export function CopyWhere({
  here,
  cli,
  path,
  label,
  onPick,
  onMount,
}: {
  /** 同名的几份（面板里的排第一） */
  here: LibraryItem[]
  cli: string
  path: string
  label: (id: string) => string
  onPick: (cli: string) => void
  /** 面板里的这一份能挂给面板外的 Agent 用：去「挂载到 Agent」里它那一行 */
  onMount?: () => void
}) {
  const where = (id: string) => (id === ALL_AGENTS ? t('面板里') : label(id))
  return (
    <div className="flex flex-wrap items-center gap-2">
      {here.length > 1 ? (
        <Segmented
          size="sm"
          label={t('看哪一份')}
          value={cli}
          onChange={onPick}
          options={here.map((i) => ({ id: i.cli, label: where(i.cli) }))}
        />
      ) : (
        <Badge className="text-caption">{where(cli)}</Badge>
      )}
      <span className="text-footnote text-subtle">
        {cli !== ALL_AGENTS ? (
          t('这个 Agent 自己的目录')
        ) : onMount ? (
          <>
            {t('面板启动的 Agent 都能用。在面板外也要用的话，')}
            <Button variant="link" onClick={onMount}>
              {t('去「挂载到 Agent」勾上')}
            </Button>
          </>
        ) : (
          t('只有面板启动的 Agent 用得到，不放进 Agent 自己的目录')
        )}
      </span>
      <span className="ml-auto min-w-0 truncate font-mono text-caption text-subtle" title={path}>
        {path}
      </span>
    </div>
  )
}

export function AgentCopyNotice({
  cli,
  kind,
  name,
  cliName,
  hasPanelCopy,
  onAdopted,
}: {
  cli: string
  kind: 'skill' | 'command'
  name: string
  cliName: string
  hasPanelCopy: boolean
  /** 收进面板之后：页面重读列表、切到面板里那一份 */
  onAdopted: () => void
}) {
  const [busy, setBusy] = useState(false)
  // 面板里已经有同名的：问要不要覆盖（记着这次是移还是复制）
  const [clash, setClash] = useState<{ move: boolean } | null>(null)
  const adopt = async (move: boolean, overwrite = false) => {
    setBusy(true)
    try {
      const r = await api.adoptLibraryItem({ cli, kind, name, move, overwrite })
      if (r.exists) return setClash({ move })
      setClash(null)
      toast.success(
        move ? t('已移到面板，{cli} 目录里的原件进了回收站（30 天内能找回）', { cli: cliName }) : t('已复制到面板'),
      )
      onAdopted()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-surface-2 px-3 py-2">
      <Lock className="h-3.5 w-3.5 shrink-0 text-subtle" />
      <span className="min-w-0 flex-1 text-footnote leading-relaxed text-muted">
        {t('这一份在 {cli} 自己的目录里，你在终端里用 {cli} 时也会读到。面板只看不改。', { cli: cliName })}
        {hasPanelCopy && t('面板里已经有一份同名的。')}
      </span>
      {/* 移走是推荐的：留着的话面板里的这个 Agent 会同时读到两份同名的 */}
      <Button size="sm" onClick={() => void adopt(true)} disabled={busy}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightToLine className="h-3.5 w-3.5" />}
        {t('移到面板')}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => void adopt(false)} disabled={busy}>
        <Copy className="h-3.5 w-3.5" />
        {t('复制到面板')}
      </Button>
      <ConfirmDialog
        open={clash !== null}
        onOpenChange={(o) => !o && setClash(null)}
        title={t('面板里已经有「{name}」了', { name })}
        description={t('用 {cli} 目录里的这一份盖掉面板里的？被盖掉的那份进回收站，30 天内能找回。', {
          cli: cliName,
        })}
        confirmText={t('覆盖')}
        onConfirm={() => adopt(!!clash?.move, true)}
      />
    </div>
  )
}
