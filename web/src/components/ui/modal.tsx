import { forwardRef, type ButtonHTMLAttributes } from 'react'
import * as D from '@radix-ui/react-dialog'
import { X, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { ModalResizeHandles, useModalResize } from './modal-resize'
import { menuIsOpen } from './item-menu'

/**
 * 弹窗遮罩：Modal、Sheet 和各处手写的 D.Overlay 用同一个，透明度只在 index.css 的 --scrim 定义。
 * z-40 压在页面上、弹窗本体是 z-50
 */
export const MODAL_OVERLAY = 'fixed inset-0 z-40 bg-scrim anim-scrim'

/**
 * 弹窗尺寸档：每档宽度固定（窄屏才缩到屏宽减边距），并有一个最小高度，内容少时也按这个高度画，
 * 不会一会儿矮一会儿高（用户要求「宽度固定、不同弹窗宽度不同、定个最小高度」）。最小高度不超过视口能放下的高度。
 * - sm 420：确认、改名这类一两行的小表单，不设最小高度
 * - md 520：常规表单（默认），最小高 320
 * - lg 800：宽表单，最小高 480
 * - term 1600：命令行 / 工具输出这类文本查看窗口（长命令、长路径一行放得下；用户嫌 800 太窄要宽一倍），最小高 560
 * - xl 1100：文件、工作流运行、审阅这类大块查看器和带侧栏的编辑器，最小高 640
 * - full：几乎铺满，只给本身就是一个应用的窗口（Chat、AI 处理）
 * - diff：差异窗口：宽度接近铺满，高度跟内容走、最长到视口。左右对照要宽；短差异不留一大块空白
 * - fit：一次编辑的差异：xl 的宽度，跟着内容高，最高到视口（通常就几行，铺满太空）
 */
const SIZES = {
  sm: 'max-w-[420px]',
  md: 'max-w-[520px] min-h-[min(320px,calc(100dvh-3.75rem))]',
  lg: 'max-w-[800px] min-h-[min(480px,calc(100dvh-3.75rem))]',
  xl: 'max-w-[1100px] min-h-[min(640px,calc(100dvh-3.75rem))]',
  term: 'max-w-[1600px] min-h-[min(560px,calc(100dvh-3.75rem))]',
  // 照 Claude Code 网页版的方案弹窗：四周各留 30px 露出背后的页面，不设最大宽度，大屏上也铺满
  full: 'h-[calc(100dvh-3.75rem)] max-h-none w-[calc(100%-3.75rem)] max-w-none',
  // 不设最小高度：外层没有固定高度时 flex 容器按内容收缩，长差异到 max-h 后由正文自己滚动（见 DiffShell）
  diff: 'max-h-[calc(100dvh-3.75rem)] max-w-[calc(100%-3.75rem)]',
  fit: 'max-h-[calc(100dvh-3.75rem)] max-w-[1100px] min-h-[min(320px,calc(100dvh-3.75rem))]',
} as const

export type ModalSize = keyof typeof SIZES

/**
 * 弹窗外壳（照 Claude Code 网页版的方案弹窗）：圆角 8、一圈前景色 7% 的细线、深色下比页面亮一档的窗口色。
 * Modal 和各处手写 D.Content 的弹窗（确认框）都用这一份，改外壳只改这里和 index.css 的 --c-modal-*
 */
export const MODAL_SURFACE =
  'flex flex-col overflow-hidden rounded-(--c-modal-radius) border-(length:--c-modal-border) border-(color:--modal-edge) bg-(--c-modal-bg) shadow-pop'

/** 标题栏右侧管窗口的按钮：24px 见方、16px 图标、前景灰，悬停出浅底（方案弹窗右上角那一排） */
export const MODAL_BTN =
  'grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40 aria-pressed:text-fg data-[state=open]:bg-active data-[state=open]:text-fg [&>svg]:h-4 [&>svg]:w-4'

/** 标题栏的外框（ModalHeader 用的同一份）：标题栏里内容太特殊、只能自己排的弹窗直接套这个 class */
export const MODAL_HEADER =
  'flex h-[2.0625rem] shrink-0 items-center gap-2 border-b border-(color:--modal-edge) pr-1.5 pl-2.5'

/** 标题栏标题文字：13px、中等字重、前景色 */
export const MODAL_TITLE = 'min-w-0 shrink truncate text-body font-medium text-fg'

/** 已经用 IconButton（size="sm"）写的标题栏按钮叠这个 class，就和 ModalButton 一样大 */
export const MODAL_ICON_BTN = 'h-6 w-6 rounded-md text-muted hover:text-fg'

/** 标题栏上的一个图标按钮：读屏名和悬停提示同一句 label */
export const ModalButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: LucideIcon; label: string }
>(({ icon: Icon, label, className, type = 'button', ...props }, ref) => (
  <button ref={ref} type={type} aria-label={label} title={label} className={cn(MODAL_BTN, className)} {...props}>
    <Icon />
  </button>
))
ModalButton.displayName = 'ModalButton'

/** 标题栏最右边的关闭：比其他按钮的 X 略大一号（方案弹窗的 ✕ 是 18px） */
export function ModalClose({ label, onClick }: { label?: string; onClick?: () => void }) {
  return (
    <D.Close asChild>
      <ModalButton
        icon={X}
        label={label ?? t('关闭')}
        className="[&>svg]:h-[1.125rem] [&>svg]:w-[1.125rem]"
        onClick={onClick}
      />
    </D.Close>
  )
}

/**
 * 弹窗标题栏（照 Claude Code 网页版的方案弹窗）：32px 高、底下一道细线；左边 14px 灰图标 + 13px 标题 + 灰色小字说明，
 * 右边一排 24px 的图标按钮，最后是关闭。所有弹窗的标题栏都用它，别再各自写 h-14 / py-3 的头
 */
export function ModalHeader({
  icon: Icon,
  iconClass,
  title,
  titleClass,
  titleAttr,
  meta,
  children,
  aside,
  actions,
  close = true,
  className,
}: {
  icon?: LucideIcon
  /** 图标改色（排查报错用红色） */
  iconClass?: string
  /** 画进 D.Title；传 null 时调用方在 children 里自己放 D.Title */
  title: React.ReactNode
  /** 标题改字体（文件路径、命令用等宽） */
  titleClass?: string
  /** 标题被截断时的悬停全文 */
  titleAttr?: string
  /** 标题后面的灰色小字（时间、来源、名字） */
  meta?: React.ReactNode
  /** 紧跟在标题、说明后面的内容（标签…） */
  children?: React.ReactNode
  /** 靠右、排在图标按钮前面的内容（状态胶囊、嵌入对话自己的工具） */
  aside?: React.ReactNode
  /** 右侧图标按钮（ModalButton），排在关闭前面 */
  actions?: React.ReactNode
  /** 不画关闭按钮：false；要自己处理关闭（最小化到浮条）时传 ModalClose 之外的按钮进 actions */
  close?: boolean
  className?: string
}) {
  return (
    <header className={cn(MODAL_HEADER, className)}>
      {Icon && <Icon className={cn('h-3.5 w-3.5 shrink-0 text-subtle', iconClass)} />}
      {title !== null && (
        <D.Title title={titleAttr} className={cn(MODAL_TITLE, titleClass)}>
          {title}
        </D.Title>
      )}
      {meta && <span className="min-w-0 shrink-[2] truncate text-footnote text-subtle">{meta}</span>}
      {children}
      <span className="flex-1" />
      {aside}
      {(actions || close) && (
        <div className="flex shrink-0 items-center gap-0.5">
          {actions}
          {close && <ModalClose />}
        </div>
      )}
    </header>
  )
}
/** 给样式表展示用（设置 → 组件） */
export const MODAL_SIZES = Object.keys(SIZES) as ModalSize[]

/** 表单弹窗：标题、内容、底部操作；改到一半点到外面不关闭，免得白填 */
export function Modal({
  open,
  onOpenChange,
  title,
  children,
  footer,
  wide,
  size,
  bare,
  closeOnOutside,
  stacked,
  onOpenAutoFocus,
  onEscapeKeyDown,
  resizeKey,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * bare 时不画出来，只给读屏当弹窗名。bare 且传 null：调用方在自己画的标题栏里放 D.Title
   * （标题里带路径、状态这类富内容时），免得同一个标题读两遍
   */
  title: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  /** 旧写法，等于 size="lg"；同时给了 size 时以 size 为准 */
  wide?: boolean
  size?: ModalSize
  /** 只要外壳（遮罩、居中、圆角卡片、Esc 关闭）：标题栏、内容留白、底栏都由调用方自己画（查看器、预览） */
  bare?: boolean
  /** 点到外面就关：只看不填的弹窗（预览、详情）用；表单默认不关 */
  closeOnOutside?: boolean
  /** 从另一个弹窗里打开、要整个压在它上面（文件预览里点开的差异）：遮罩和本体各抬高一层 */
  stacked?: boolean
  /** 打开时的默认焦点自己指定（preventDefault 后聚焦默认按钮）；不传时 Radix 聚焦第一个可聚焦元素 */
  onOpenAutoFocus?: (e: Event) => void
  /** Esc 先给调用方：弹窗里还有一层自己的编辑态（新建文件夹的输入框）时 preventDefault 只退出那一层，不关弹窗 */
  onEscapeKeyDown?: (e: KeyboardEvent) => void
  /**
   * 尺寸记忆的键：默认按「尺寸档 + 标题」区分弹窗（见 lib/modal-size.ts），
   * 同一档、同一标题的多个弹窗要各记各的（例如不同文件的预览）时传一个稳定的 key
   */
  resizeKey?: string
  /** 加在弹窗本体上（固定高度、换底色等） */
  className?: string
}) {
  const tier = size ?? (wide ? 'lg' : 'md')
  const resize = useModalResize({ open, title, tier, resizeKey })
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className={cn(MODAL_OVERLAY, stacked && 'z-[60]')} />
        <D.Content
          ref={resize.contentRef}
          style={resize.contentStyle}
          aria-describedby={undefined}
          onInteractOutside={(e) => {
            // 弹窗里右键开的菜单、右下角的提示都画在 body 上，点它们对弹窗来说是「点到外面」，不能因此关掉弹窗
            if (!closeOnOutside || (e.target as Element | null)?.closest?.('[role=menu], [data-sonner-toaster]'))
              e.preventDefault()
          }}
          onOpenAutoFocus={onOpenAutoFocus}
          onEscapeKeyDown={(e) => {
            // 弹窗里开着右键菜单时 Esc 只关菜单（菜单自己听 keydown 关掉），弹窗留着（用户 2026-11-24，GM 参数关联右键菜单）
            if (menuIsOpen()) return e.preventDefault()
            // 弹窗里的搜索框有字时 Esc 只清搜索框（框自己清）：Radix 在 document 上先收到 Esc，框里 stopPropagation 拦不住
            const el = e.target
            if (el instanceof HTMLInputElement && el.hasAttribute('data-esc-clears') && el.value)
              return e.preventDefault()
            onEscapeKeyDown?.(e)
          }}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-3.75rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 anim-dialog focus:outline-none',
            MODAL_SURFACE,
            SIZES[tier],
            stacked && 'z-[70]',
            className,
          )}
        >
          <ModalResizeHandles resize={resize} />
          {bare ? (
            <>
              {title !== null && <D.Title className="sr-only">{title}</D.Title>}
              {children}
            </>
          ) : (
            <>
              <ModalHeader title={title} />
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">{children}</div>
              {footer && (
                <div className="flex items-center gap-2 border-t border-(color:--modal-edge) px-5 py-3">{footer}</div>
              )}
            </>
          )}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
