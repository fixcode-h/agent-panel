import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * 换页、换对话时内容从下方 6px 淡入（ADR 0097）。enterKey 变了就重放一次（换了 key 就是新的一块）；
 * 不做退场，切换不会变慢。设置里关了「切换页面」时没有动画（index.css 的动效开关）。
 * 注意：换 key 会让里面的组件重挂，只包在本来就会整体换掉的那一层（路由页、对话主区）。
 */
export function PageEnter({
  enterKey,
  className,
  children,
}: {
  enterKey: string
  className?: string
  children: ReactNode
}) {
  return (
    <div key={enterKey} className={cn('page-enter', className)}>
      {children}
    </div>
  )
}
