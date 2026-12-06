import { useState } from 'react'
import { Copy } from 'lucide-react'
import type { ManualInstall } from '@shared/mcp-library/manual'
import { t } from '@shared/i18n'
import { copyText } from '@/lib/copy-text'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Segmented } from '@/components/ui/segmented'

/** 其他 Agent（Cursor 等）：通用的 mcpServers 写法，页签 id 用空串 */
export const OTHER = ''

/** 一段要复制的文字：标题 + 等宽块 + 复制按钮 */
function CopyBlock({ label, hint, text }: { label: string; hint?: string; text: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-footnote font-medium text-muted">{label}</span>
        {hint && (
          <code className="min-w-0 truncate font-mono text-footnote text-subtle" title={hint}>
            {hint}
          </code>
        )}
        <span className="flex-1" />
        <IconButton
          icon={Copy}
          size="xs"
          label={t('复制')}
          onClick={() => void copyText(text, { done: t('已复制') })}
        />
      </div>
      <pre className="max-h-[260px] overflow-auto rounded-md bg-sel/50 px-3 py-2 font-mono text-footnote whitespace-pre-wrap break-all text-fg">
        {text}
      </pre>
    </div>
  )
}

/**
 * 手动安装（用户 2026-12-06「MCP 页提供手动安装」）：每个 CLI 一页，给一行安装命令和配置文件片段，
 * 另有「其他 Agent」页给通用的 mcpServers 写法。manual 为空时先填名字、点「生成」发新凭据（onIssue），
 * 已有接入方再拿配置时直接传 manual。
 */
export function ManualInstallDialog({
  open,
  onOpenChange,
  manual,
  initialCli,
  onIssue,
  defaultName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  manual?: ManualInstall[]
  initialCli?: string
  /** 发新凭据，返回各 CLI 的手动安装内容 */
  onIssue?: (name: string) => Promise<void>
  defaultName?: string
}) {
  const [name, setName] = useState(defaultName ?? '')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState(initialCli ?? OTHER)
  const list = manual ?? []
  const cur = list.find((m) => m.cli === tab)
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      wide
      title={t('手动安装')}
      footer={
        manual ? (
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t('完成')}
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              {t('取消')}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await onIssue?.(name.trim())
                } finally {
                  setBusy(false)
                }
              }}
            >
              {t('生成凭据和配置')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {!manual ? (
          <>
            <p className="text-body text-muted">
              {t(
                '会发一个新的接入凭据，然后给出各个 Agent 的安装命令和配置片段，复制到那台电脑上执行或粘贴就行。面板不改任何文件。',
              )}
            </p>
            <Input
              value={name}
              placeholder={t('这个接入方的名字，例如 公司电脑的 Claude Code')}
              onChange={(e) => setName(e.target.value)}
              aria-label={t('接入方名字')}
            />
          </>
        ) : (
          <>
            <Segmented
              size="sm"
              label={t('装到哪个 Agent')}
              value={tab}
              onChange={setTab}
              options={list.map((m) => ({ id: m.cli, label: m.label }))}
            />
            {cur?.command && <CopyBlock label={t('在终端里执行这一行')} text={cur.command} />}
            {cur && (
              <CopyBlock
                label={cur.command ? t('或者把这段合并进配置文件') : t('把这段合并进配置文件')}
                hint={cur.file}
                text={cur.snippet}
              />
            )}
            <p className="text-footnote text-subtle">
              {t('凭据在配置的环境变量里，别发给别人；不用了在这一页撤销，它马上失效。')}
            </p>
          </>
        )}
      </div>
    </Modal>
  )
}
