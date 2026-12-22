import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { t } from '@shared/i18n'
import { DirBrowser } from '@/components/projects/DirPicker'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** 「保存到」：能直接写路径，也能点文件夹图标在本机目录里挑；空着就是默认的下载文件夹。各下载工具共用 */
export function SaveDirInput({
  value,
  onChange,
  defaultDir,
  size,
  className,
}: {
  value: string
  onChange: (dir: string) => void
  /** 空着时存到哪，当占位文字 */
  defaultDir: string
  size?: 'sm'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className={cn('relative min-w-0', className)}>
      <Input
        size={size}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={defaultDir}
        className="pr-9 font-mono text-footnote"
        spellCheck={false}
        aria-label={t('保存到')}
        title={value || defaultDir}
      />
      <IconButton
        icon={FolderOpen}
        size="xs"
        label={t('选择文件夹')}
        className="absolute top-1/2 right-1.5 -translate-y-1/2"
        onClick={() => setOpen(true)}
      />
      <DirBrowser
        open={open}
        start={value || defaultDir}
        onOpenChange={setOpen}
        onPick={(p) => {
          onChange(p)
          setOpen(false)
        }}
        title={t('保存到哪个文件夹')}
        description={t('下好的文件放在这里')}
      />
    </div>
  )
}
