import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { motionMs, motionOn } from '@/lib/motion'

/**
 * 数字变了时从旧值滚到新值（旧数往上走、新数从下面上来，ADR 0097）。计数、统计卡用。
 * 设置里档位不到「丰富」或关了「数字滚动」时直接显示新值。宽度按新值，不预留。
 */
export function NumberRoll({ value, className }: { value: number | string; className?: string }) {
  const [old, setOld] = useState<number | string | null>(null)
  const last = useRef(value)
  useEffect(() => {
    if (last.current === value) return
    const from = last.current
    last.current = value
    if (!motionOn('number')) return
    setOld(from)
    const id = window.setTimeout(() => setOld(null), motionMs(200) + 20)
    return () => window.clearTimeout(id)
  }, [value])
  if (old === null) return <span className={className}>{value}</span>
  return (
    <span className={cn('num-roll', className)}>
      <span key={`o${old}`} data-old aria-hidden>
        {old}
      </span>
      <span key={`n${value}`} data-new>
        {value}
      </span>
    </span>
  )
}
