import { useState } from 'react'
import { ChevronRight, CircleAlert, CircleCheck, Download, TriangleAlert } from 'lucide-react'
import type { Alert } from '@shared/schema'
import { alertInfo, BLOCKED_LEAD, isPanelFault, PANEL_FAULT_ALERT } from '@shared/alerts'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { AiFixButton } from '@/components/ui/ai-fix'
import { Button } from '@/components/ui/button'
import type { AnalysisScope } from '@shared/analysis-home'
import { CopyButton } from '@/components/chat/ChatMessage'
import { taskExportActions } from './task-view-actions'

/**
 * 对话里的报错和警告：和工具行一样是一行，带底色一眼认得出（警告黄、错误红、已恢复灰）。
 * 一行里是这一类的名字和面板写的那句话；点开看这是什么、怎么办和原始信息，可以复制或交给 AI 处理
 */
export function AlertRow({
  alert,
  text,
  conversation,
  cwd,
  home,
  className,
}: {
  alert: Alert
  /** 面板写的那句话：一行里显示第一行，点开显示全文 */
  text: string
  /** 报错前后的对话：交给 AI 时一起带上 */
  conversation?: string
  cwd?: string
  /** 报错属于哪里：项目里对话的报错在项目里另开顶层对话、子对话里的开在它所属顶层对话下（见 shared/analysis-home.ts） */
  home?: AnalysisScope
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const info = alertInfo(alert.kind, alert.detail)
  const done = !!alert.resolved
  const error = !done && alert.level === 'error'
  const Icon = done ? CircleCheck : error ? CircleAlert : TriangleAlert
  const fault = alert.kind === 'panel' && isPanelFault(alert.detail)
  const imported = home?.kind === 'task' && !!home.task.imported
  // 「它说的卡点」就是那一行写的话，不再当原始信息重复一遍（shared/alerts.ts）；
  // 面板工具故障的开头是给程序认的固定中文，显示时换成界面语言的
  const detail = alert.detail.startsWith(BLOCKED_LEAD)
    ? ''
    : fault
      ? t('连着没调成的面板工具：') + alert.detail.slice(PANEL_FAULT_ALERT.length).trim()
      : alert.detail.trim()
  const body = text.trim()
  // 可能是面板的问题：开发者要看这个对话才查得出来，导出直接放在这一行上，不用去标题栏的菜单里找。导入来的只能看，不给
  const exportId = !done && fault && home?.kind === 'task' && !imported ? home.task.id : ''
  const report = [body, detail && detail !== body ? `${t('原始信息：')}\n${detail}` : ''].filter(Boolean).join('\n\n')
  return (
    <div
      role={done ? undefined : 'alert'}
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border text-left text-xs',
        done ? 'border-line bg-field' : error ? 'border-danger/35 bg-danger/8' : 'border-warning/40 bg-warning/10',
        className,
      )}
    >
      {/* 窄的时候（手机、英文界面）按钮换到下一行，不压在标题上：basis 是图标、标题和箭头要的宽度 */}
      <div className="flex min-w-0 flex-wrap items-center">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          title={open ? t('收起') : t('点开看原因和怎么办')}
          className="group flex min-w-0 shrink grow basis-56 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left"
        >
          <Icon className={cn('h-3.5 w-3.5 shrink-0', done ? 'text-subtle' : error ? 'text-danger' : 'text-warning')} />
          <span className={cn('shrink-0 font-medium', done ? 'text-muted' : error ? 'text-danger' : 'text-warning')}>
            {info.title}
          </span>
          <span className={cn('min-w-0 flex-1 truncate', done ? 'text-subtle' : 'text-fg/80')}>
            {body.split('\n')[0]}
          </span>
          {done && (
            <span className="shrink-0 rounded-sm bg-sel px-1.5 py-px text-caption text-subtle">{t('已恢复')}</span>
          )}
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-subtle transition',
              open ? 'rotate-90' : 'opacity-60 group-hover:opacity-100',
            )}
          />
        </button>
        {exportId && (
          <Button
            size="sm"
            variant="secondary"
            className="my-1 mr-1.5 ml-auto h-6 shrink-0 px-2 text-xs"
            title={t('连同它分出的子对话一起导出，导入后父子结构能还原')}
            onClick={() => void taskExportActions({ id: exportId }).exportIt()}
          >
            <Download className="h-3.5 w-3.5" />
            {t('导出对话')}
          </Button>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-line/60 px-3 py-2.5 leading-relaxed">
          {body.includes('\n') && <p className="whitespace-pre-wrap text-fg/85 [overflow-wrap:anywhere]">{body}</p>}
          {done && <p className="text-success">{alert.resolved}</p>}
          <Section label={t('这是什么')} text={info.what} />
          {/* 导入来的没有导出按钮，也不是在这台电脑上坏的：不叫人去点一个找不到的按钮 */}
          {!(fault && imported) && <Section label={t('怎么办')} text={info.fix} />}
          {detail && detail !== body && (
            <div className="flex flex-col gap-1">
              <span className="font-medium text-muted">{t('原始信息')}</span>
              <pre className="max-h-60 overflow-auto rounded-md bg-field px-2.5 py-2 font-mono text-caption whitespace-pre-wrap text-fg/80 [overflow-wrap:anywhere]">
                {detail}
              </pre>
            </div>
          )}
          <div className="flex gap-1">
            <CopyButton text={`${info.title}\n${report}`} label={t('复制报错')} className="h-6 w-6 bg-card/60" />
            {!done && (
              <AiFixButton
                size="icon-sm"
                variant="ghost"
                className="h-6 w-6 bg-card/60"
                issue={{
                  title: t('对话里的报错：{line}', { line: `${info.title} · ${body.split('\n')[0]}`.slice(0, 80) }),
                  error: report,
                  context: `这条报错出现在 Agent 面板的对话里，分类是「${info.title}」：${info.what}`,
                  conversation: conversation ?? '',
                  cwd: cwd ?? '',
                  home,
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Section({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-muted">{label}</span>
      <span className="text-fg/80">{text}</span>
    </div>
  )
}
