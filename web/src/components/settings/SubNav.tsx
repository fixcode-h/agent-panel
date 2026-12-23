import { cn } from '@/lib/utils'

/**
 * 设置里的二级列表（Agent、MCP、插件参数共用）：窗口够宽时在内容左边单独占一列，不够宽时排在内容上面，一行放不下就换行，手机上横着滚。
 *
 * 分界用 1200px，不用左栏那个 768px：左栏和二级列表一共占 452px，窗口 900 宽时内容只剩三百多，
 * 「标题 + 280px 控件」的设置行会挤成一个字一行，三档模型的下拉叠在一起，环境变量的值一个都看不见。
 * 列表里只在单独占一列时才显示的东西（组名、状态点）用同一个分界，见 SUB_WIDE
 */
export function SubNav({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <nav
      aria-label={label}
      className="flex shrink-0 gap-0.5 overflow-x-auto border-b p-2 md:flex-wrap min-[1200px]:w-[232px] min-[1200px]:flex-col min-[1200px]:flex-nowrap min-[1200px]:overflow-y-auto min-[1200px]:border-r min-[1200px]:border-b-0 min-[1200px]:p-3 min-[1200px]:pt-6"
    >
      {children}
    </nav>
  )
}

/** 二级列表单独占一列时才显示的类名：行尾状态点、组名 */
export const SUB_WIDE = { flex: 'hidden min-[1200px]:flex', block: 'hidden min-[1200px]:block' }

/** 二级列表里一行的宽度：横排时跟着文字，占一列时铺满 */
export const SUB_ROW = 'w-auto shrink-0 whitespace-nowrap min-[1200px]:w-full'

/** 二级列表里的组名 */
export function SubNavGroup({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(SUB_WIDE.flex, 'px-2.5 pt-4 pb-1.5 text-caption font-medium tracking-wide text-subtle', className)}
    >
      {children}
    </span>
  )
}
