import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * 设了全局三档以后，默认 Agent、CLI 页的登录方式和它自己的三档只管点名用它的角色和对话。
 * 以前习惯在那里切的人切了没反应会以为坏了，所以这几处都写一句，带去「模型」页的链接
 */
export function TiersNote({
  children,
  onGo,
  className,
}: {
  children: React.ReactNode
  onGo: () => void
  className?: string
}) {
  return (
    <span className={cn('text-body leading-relaxed text-muted', className)}>
      {children}{' '}
      <Button variant="link" className="inline" onClick={onGo}>
        {t('去看看')}
      </Button>
    </span>
  )
}
