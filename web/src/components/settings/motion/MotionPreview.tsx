import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { t } from '@shared/i18n'
import type { MotionId } from '@shared/motion/registry'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Segmented } from '@/components/ui/segmented'
import { StatusPill } from '@/components/ui/status-pill'
import { ListPresence, Loadable, NumberRoll, PageEnter, Skeleton } from '@/components/ui/motion'

/** 预览台里一行示例 */
function DemoRow({ text, done }: { text: string; done?: boolean }) {
  return (
    <div className="flex h-8 items-center gap-2 rounded-md px-2 text-body">
      <span className="h-3.5 w-3.5 shrink-0 rounded border border-line-strong" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <StatusPill tone={done ? 'ok' : 'run'}>{done ? t('待查看') : t('执行中')}</StatusPill>
    </div>
  )
}

const ROWS = [t('整理能力对照表'), t('周报写作助手'), t('排查侧栏时间')]

/**
 * 设置 →「动效」里点「预览」时放的示例：每次点都换 key 从头放一遍，按当前的档位、速度和逐项开关走，
 * 关掉的项点了就是瞬间完成（和页面上一样）
 */
export function MotionPreview({ id }: { id: MotionId }) {
  const [step, setStep] = useState(0)
  // 挂上后过一会儿切到「之后」的样子：页签滑过去、行被删、数据到了、状态换了
  useEffect(() => {
    const a = window.setTimeout(() => setStep(1), 350)
    return () => window.clearTimeout(a)
  }, [])
  const after = step > 0
  switch (id) {
    case 'popup':
      return (
        <div className="anim-pop w-60 rounded-(--c-menu-radius) bg-pop p-1 shadow-pop">
          {ROWS.map((r) => (
            <div key={r} className="rounded-md px-2 py-1.5 text-body hover:bg-hover">
              {r}
            </div>
          ))}
        </div>
      )
    case 'collapse':
      return (
        <div className="w-72">
          <div className="px-2 py-1 text-body font-medium">src/cart</div>
          <Collapse open={after}>
            {ROWS.map((r) => (
              <DemoRow key={r} text={r} />
            ))}
          </Collapse>
        </div>
      )
    case 'tabs':
      return (
        <Segmented
          label={t('预览')}
          value={after ? 'c' : 'a'}
          onChange={() => {}}
          options={[
            { id: 'a', label: t('界面') },
            { id: 'b', label: t('输入') },
            { id: 'c', label: t('运行') },
          ]}
        />
      )
    case 'page':
      return (
        <PageEnter enterKey={String(step)} className="w-72">
          <div className="px-2 pb-1 text-body font-medium">{t('对话总览')}</div>
          <DemoRow text={ROWS[0]} done />
          <DemoRow text={ROWS[1]} />
        </PageEnter>
      )
    case 'list':
      return (
        <div className="w-72">
          <ListPresence items={after ? [ROWS[0], ROWS[2]] : ROWS} itemKey={(r) => r}>
            {(r) => <DemoRow text={r} />}
          </ListPresence>
        </div>
      )
    case 'skeleton':
      return <SkeletonDemo />
    case 'state':
      return (
        <div className="flex items-center gap-2">
          <StatusPill tone={after ? 'ok' : 'run'}>{after ? t('待查看') : t('执行中')}</StatusPill>
        </div>
      )
    case 'press':
      return (
        <Button variant="primary" onClick={() => {}}>
          <Check className="h-3.5 w-3.5" />
          {t('按住试试')}
        </Button>
      )
    case 'stagger':
      return (
        <div className="w-72">
          {ROWS.map((r, i) => (
            <div key={r} className="stagger-in" style={{ '--i': i } as React.CSSProperties}>
              <DemoRow text={r} />
            </div>
          ))}
        </div>
      )
    case 'number':
      return (
        <div className="flex items-baseline gap-2 text-body text-subtle">
          <NumberRoll value={after ? 8 : 7} className="font-mono text-heading font-semibold text-fg" />
          {t('等你处理')}
        </div>
      )
    case 'loops':
      return <span className="thinking-shimmer text-body">{t('正在思考…')}</span>
  }
}

function SkeletonDemo() {
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const a = window.setTimeout(() => setLoading(false), 1600)
    return () => window.clearTimeout(a)
  }, [])
  return (
    <Loadable loading={loading} skeleton={<Skeleton rows={2} rowHeight={32} sub={false} className="w-72" />}>
      <div className="w-72">
        <DemoRow text={ROWS[0]} done />
        <DemoRow text={ROWS[1]} />
      </div>
    </Loadable>
  )
}
