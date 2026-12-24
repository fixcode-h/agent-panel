import { Globe, Plug, Puzzle, type LucideIcon } from 'lucide-react'
import type { PortabilityInfo, SkillPortability } from '@shared/skills/portability'
import { t } from '@shared/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * 技能和面板关联度的三种显示（ADR 0100）：徽标、详情页的说明条、安装弹窗顶上的那一块共用这一份，
 * 级别的口径只在 shared/skills/portability.ts 判定
 */
interface Look {
  label: string
  tone: 'success' | 'warning' | 'danger'
  icon: LucideIcon
  box: string
  text: string
}
const PORTABILITY_LOOK: Record<SkillPortability, Look> = {
  standalone: {
    label: t('离开面板也能用'),
    tone: 'success',
    icon: Globe,
    box: 'bg-success/8',
    text: t(
      '正文只写通用的规范和做法，装到 Agent 后在终端里直接用也一样。面板里才有的做法在技能的 panel.md 里，装出去的副本不带。',
    ),
  },
  enhanced: {
    label: t('面板增强'),
    tone: 'warning',
    icon: Puzzle,
    box: 'bg-warning/10',
    text: t(
      '主体离开面板也能用；其中用到面板工具的步骤离开面板时改成直接写在回复里。装到 Agent 时会在副本开头自动加一段「不在面板里时」的说明。',
    ),
  },
  'needs-tools': {
    label: t('只能在面板用'),
    tone: 'danger',
    icon: Plug,
    box: 'bg-danger/8',
    text: t('核心步骤靠面板或插件提供的工具，在终端里直接用 CLI 时这些工具不存在，Agent 照着技能去调就会失败。'),
  },
}

/** 离不开工具、但工具能跟着一起挂出去的（ADR 0113）：单独装过去用不了，不能说成「只能在面板用」 */
const WITH_TOOLS: Look = {
  label: t('要和工具一起用'),
  tone: 'warning',
  icon: Plug,
  box: 'bg-warning/10',
  text: t('核心步骤靠插件的工具，单独装过去会调不到。在「挂载到 Agent」里勾上它，工具会一起带过去。'),
}
const lookOf = (info: PortabilityInfo) => (info.mountable ? WITH_TOOLS : PORTABILITY_LOOK[info.level])

const ICON_TONE = { success: 'text-success', warning: 'text-warning', danger: 'text-danger' }

export function PortabilityBadge({ info }: { info?: PortabilityInfo }) {
  if (!info) return null
  const look = lookOf(info)
  return (
    <Badge tone={look.tone} className="text-caption" title={info.inferred ? t('技能没写声明，按正文推断') : undefined}>
      <look.icon className="h-3 w-3" />
      {look.label}
    </Badge>
  )
}

/** 一块淡底色的说明：级别、为什么、用到哪些工具 */
export function PortabilityNote({
  info,
  className,
  onMount,
}: {
  info: PortabilityInfo
  className?: string
  /** 去「挂载到 Agent」里这个技能的那一行；只有能连工具一起挂的才显示 */
  onMount?: () => void
}) {
  const look = lookOf(info)
  return (
    <div className={cn('flex items-start gap-2 rounded-lg px-3 py-2 text-footnote', look.box, className)}>
      <look.icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', ICON_TONE[look.tone])} />
      <span className="leading-relaxed text-muted">
        <b className="font-medium text-fg">{look.label}：</b>
        {look.text}
        {info.tools.length > 0 && (
          <>
            {' '}
            {t('用到的工具：')}
            {info.tools.map((x, i) => (
              <span key={x}>
                {i > 0 && t('、')}
                <span className="font-mono text-fg">{x}</span>
              </span>
            ))}
          </>
        )}
        {info.mountable && onMount && (
          <>
            {' '}
            <Button variant="link" onClick={onMount}>
              {t('去挂载')}
            </Button>
          </>
        )}
      </span>
    </div>
  )
}
