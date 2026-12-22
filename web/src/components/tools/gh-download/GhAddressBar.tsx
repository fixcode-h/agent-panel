import { Copy, Download, ExternalLink, Link2 } from 'lucide-react'
import { t } from '@shared/i18n'
import type { DownloadSourceRow, normalizeGithubInput } from '@shared/tools/gh-download'
import { copyText } from '@/lib/copy-text'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { SaveDirInput } from '../frame/SaveDirInput'

/** 最上面整条：贴地址、点下载；下面一行说会下到什么、从哪个来源先试、存到哪 */
export function GhAddressBar({
  input,
  onInput,
  norm,
  first,
  auto,
  dir,
  onDir,
  defaultDir,
  busy,
  onStart,
}: {
  input: string
  onInput: (v: string) => void
  /** 整理后的地址；没填是 null，认不出来带 error */
  norm: ReturnType<typeof normalizeGithubInput> | null
  /** 第一个要试的来源 */
  first?: DownloadSourceRow
  auto: boolean
  dir: string
  onDir: (v: string) => void
  defaultDir: string
  busy: boolean
  onStart: () => void
}) {
  const bad = norm && 'error' in norm ? norm.error : ''
  const name = norm && 'name' in norm ? norm.name : ''
  const ready = !!name && !!first?.url && !busy
  return (
    <div className="@container shrink-0 border-b bg-panel px-4 py-4 md:px-5" data-gh-address>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Link2 className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input
            value={input}
            onChange={(e) => onInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && ready && onStart()}
            placeholder="https://github.com/owner/repo/releases/download/v1.0/app.zip"
            className="h-11 pl-10 font-mono text-body"
            spellCheck={false}
            aria-label={t('GitHub 地址')}
            aria-invalid={!!bad}
          />
        </div>
        <Button className="h-11 px-5" onClick={onStart} disabled={!ready}>
          <Download className="h-4 w-4" />
          {t('下载')}
        </Button>
      </div>
      <div className="mt-2.5 flex flex-col gap-x-8 gap-y-2.5 @3xl:flex-row @3xl:items-center">
        <div className="flex min-h-7 min-w-0 flex-1 items-center gap-2 text-footnote">
          {bad || !name || !first?.url ? (
            <span className={cn('min-w-0', bad ? 'text-warning' : 'text-subtle')}>
              {bad || (name ? t('没有能用的来源，在下面点一个') : t('贴上地址，会先告诉你下到的是什么'))}
            </span>
          ) : (
            <>
              <span className="max-w-[45%] shrink-0 truncate font-medium" title={name}>
                {name}
              </span>
              <span className="shrink-0 text-muted">
                {auto ? t('先试 {source}', { source: first.label }) : t('走 {source}', { source: first.label })}
              </span>
              <span className="min-w-0 truncate font-mono text-caption text-subtle" title={first.url}>
                {first.url}
              </span>
              <IconButton
                icon={Copy}
                label={t('复制这个地址')}
                onClick={() => void copyText(first.url!, { done: t('已复制'), fail: t('复制失败') })}
              />
              <IconButton
                icon={ExternalLink}
                label={t('交给浏览器下载')}
                onClick={() => window.open(first.url, '_blank', 'noopener')}
              />
            </>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-2.5 @3xl:w-[min(32rem,45%)]">
          <span className="shrink-0 text-footnote text-muted">{t('保存到')}</span>
          <SaveDirInput className="flex-1" size="sm" value={dir} onChange={onDir} defaultDir={defaultDir} />
        </div>
      </div>
    </div>
  )
}
