import { useState } from 'react'
import { Link2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { parseShareInput, validPwd } from '@shared/tools/baidu-pan/link'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/status-pill'

/** 贴进来的整段文字里认出网址和提取码；只有提取码也认出来了才算「整段」 */
function pickApart(text: string) {
  const p = parseShareInput(text)
  return 'error' in p || !p.pwd ? null : p
}

/**
 * 文件区最上面的「地址栏」：贴分享链接就能看里面有什么，不会马上转存。
 * 整段分享文字贴进来时拆成网址和提取码两格，并直接打开
 */
export function PanLinkBar({
  busy,
  disabled,
  onOpen,
}: {
  busy: boolean
  disabled: boolean
  onOpen: (link: string, pwd: string) => void
}) {
  const [link, setLink] = useState('')
  const [pwd, setPwd] = useState('')
  const [error, setError] = useState('')

  const change = (text: string) => {
    setError('')
    const p = pickApart(text)
    setLink(p ? p.url : text)
    if (p) setPwd(p.pwd)
  }
  const open = () => {
    const p = parseShareInput(link)
    if ('error' in p) return setError(p.error)
    if (!validPwd(pwd)) return setError(t('提取码是 4 位字母或数字'))
    setError('')
    onOpen(p.url, pwd || p.pwd)
  }
  return (
    <form
      className="flex shrink-0 flex-col gap-1.5 border-b px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        open()
      }}
      data-pan-link
    >
      <div
        className={cn(
          'flex h-10 min-w-0 items-center gap-2 rounded-lg border border-line-strong bg-field pr-1 pl-3 focus-within:border-focus',
          error && 'border-warning',
        )}
      >
        <Link2 className="h-4 w-4 shrink-0 text-subtle" />
        <input
          value={link}
          onChange={(e) => change(e.target.value)}
          onPaste={(e) => {
            const p = pickApart(e.clipboardData.getData('text'))
            if (!p) return
            // 链接和提取码都有了：不用再按一次「打开」
            e.preventDefault()
            setLink(p.url)
            setPwd(p.pwd)
            setError('')
            if (!disabled) onOpen(p.url, p.pwd)
          }}
          placeholder={t('贴百度网盘的分享链接，带提取码的整段文字也行')}
          aria-label={t('分享链接')}
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-subtle"
        />
        <span aria-hidden className="h-5 w-px shrink-0 bg-line-strong" />
        <input
          value={pwd}
          onChange={(e) => {
            setError('')
            setPwd(e.target.value.trim().slice(0, 4))
          }}
          placeholder={t('提取码')}
          aria-label={t('提取码')}
          spellCheck={false}
          className="h-full w-16 shrink-0 bg-transparent text-center font-mono text-body text-fg outline-none placeholder:text-subtle"
        />
        <Button type="submit" size="sm" disabled={!link.trim() || busy || disabled}>
          {busy && <Spinner />}
          {t('打开')}
        </Button>
      </div>
      {error && <p className="pl-1 text-caption text-warning">{error}</p>}
    </form>
  )
}
