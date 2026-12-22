import { useState } from 'react'
import { FolderDown } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/menu'
import { SaveDirInput } from '../frame/SaveDirInput'
import type { PanPage } from './use-baidu-pan'

/** 存到本机哪个文件夹：按钮上写着现在的位置，点开改；关上时记下来，下次还用它 */
export function PanSaveTo({ page, dir, onDir }: { page: PanPage; dir: string; onDir: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const { data } = page
  if (!data) return null
  const now = dir.trim() || data.defaultDir
  const toggle = (v: boolean) => {
    setOpen(v)
    // 动作名给空：保存位置不该让旁边的「下载」变灰，不然改完直接点它会没反应
    if (!v && dir.trim() !== data.settings.dir)
      void page.run('', () => call(C.panSettings, { body: { ...data.settings, dir: dir.trim() } }))
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="max-w-64 min-w-0 shrink" title={t('保存到 {dir}', { dir: now })}>
          <FolderDown className="h-4 w-4 shrink-0" />
          <span className="truncate" data-pan-dir>
            {/* 路径长的时候末尾那一段最要紧，只写它；完整的在悬停提示和弹层里 */}
            {t('保存到 {dir}', { dir: now.split(/[\\/]/).filter(Boolean).pop() ?? now })}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-[min(440px,calc(100vw-32px))] flex-col gap-2 p-4">
        <span className="text-body font-medium">{t('保存到')}</span>
        <SaveDirInput value={dir} onChange={onDir} defaultDir={data.defaultDir} />
        <span className="text-caption text-subtle">{t('空着就存到 {dir}', { dir: data.defaultDir })}</span>
      </PopoverContent>
    </Popover>
  )
}
