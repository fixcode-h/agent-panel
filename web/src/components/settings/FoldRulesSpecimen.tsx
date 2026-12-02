import { Markdown } from '@/components/tasks/Markdown'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { Lock } from 'lucide-react'
import type { TaskMessage, ToolUse } from '@shared/schema'
import { t } from '@shared/i18n'
import { listDisplayRules } from '@shared/display-rules/registry'
import { componentsSnapshot, subscribeComponents } from '@/lib/appearance'
import { displayPrefs, foldLayout, replyText } from '@/lib/fold'
import { Badge } from '@/components/ui/badge'
import { FoldBar } from '@/components/ui/fold-bar'

// 样张里没有队友名要高亮
const NO_TEAM = new Set<string>()

/** 样张对话（不翻译）：读文件 → 一句预告 → 记计划 → 带标题的报告 → 结束这一轮被拒 → 一句交代 */
const at = '2026-01-01T00:00:00.000Z'
const tool = (kind: ToolUse['kind'], label: string, extra: Partial<ToolUse> = {}): ToolUse => ({
  kind,
  label,
  detail: '',
  ...extra,
})
const msg = (id: string, text: string, extra: Partial<TaskMessage> = {}): TaskMessage => ({
  id,
  role: 'agent',
  agentId: '',
  step: '',
  text,
  tools: [],
  at,
  ...extra,
})
const SAMPLE: TaskMessage[] = [
  msg('s1', '我先读一下接口清单', { thinking: '…', tools: [tool('read', 'api.lua'), tool('search', 'Clink')] }),
  msg('s2', '查清了，我记进计划再给你结论。', {
    tools: [tool('other', 'panel · set_plan', { name: 'mcp__panel__set_plan' })],
  }),
  msg('s3', '## 结论\n接口能对上 7 个，缺 2 个：\n\n- 动作时长\n- 假动作确认\n- 醉酒动作'),
  msg('s4', '', {
    tools: [tool('other', 'panel · end_turn', { name: 'mcp__panel__end_turn', failed: true, output: '…' })],
  }),
  msg('s5', '这一轮到此结束。'),
]

/** 内置规则的名字和说明：静态写出来，文案检查才认得（插件登记的自己带好翻译） */
const ruleText = (id: string): [string, string] | undefined =>
  (
    ({
      'reply.report': [t('报告正文'), t('Agent 的话：够长，或带标题、表格、代码块、几项列表')],
      'reply.last': [t('每段最后一段话'), t('一段回复收尾时说的最后一段话')],
      ask: [t('要人回答'), t('子对话的提问')],
      peer: [t('对话之间的消息'), t('父对话交代的、子对话上报的')],
      error: [t('报错和授权'), t('Agent 执行出错、授权卡')],
      'dispatch.open': [t('没办完的派单'), t('进行中的子对话、子任务、后台命令')],
      'reply.note': [t('短说明'), t('报告以外的话（「我先读这两处」）')],
      'tool.failed': [t('失败的工具调用'), t('折叠行上标红计数；改成单独一行时留在外面')],
      'tool.card': [t('插件的工具卡片'), t('插件给工具调用画的结果卡片（GameTest 跑测试这类）')],
      process: [t('干活的过程'), t('思考、工具调用、面板结果和提醒')],
    }) as Record<string, [string, string]>
  )[id]

/**
 * 设置 → 组件里的「折叠规则」（ADR 0090）：注册表里的每条规则，必显的带锁改不了；
 * 下面的预览按当前设置把一段样张回复摆出来，改了马上看得到（可调项在下面的微调面板里）
 */
export function FoldRulesSpecimen() {
  const style = useSyncExternalStore(subscribeComponents, componentsSnapshot)
  const prefs = useMemo(() => displayPrefs(style), [style])
  const layout = foldLayout(SAMPLE, undefined, prefs)
  const [open, setOpen] = useState<Record<number, boolean>>({})
  const rules = listDisplayRules()
  return (
    <div className="flex w-full max-w-3xl flex-col gap-4">
      <ul className="flex flex-col gap-1.5">
        {rules.map((r) => (
          <li key={r.id} className="flex min-w-0 items-baseline gap-2 text-body">
            <span className="shrink-0 font-medium text-fg">{ruleText(r.id)?.[0] ?? r.title}</span>
            {r.group === 'pinned' ? (
              <Badge tone="accent" className="shrink-0">
                <Lock className="size-3" />
                {t('必显')}
              </Badge>
            ) : (
              r.source && <span className="shrink-0 text-xs text-subtle">{t('{name} 登记', { name: r.source })}</span>
            )}
            <span className="min-w-0 truncate text-footnote text-subtle">{ruleText(r.id)?.[1] ?? r.desc}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2 rounded-(--c-card-radius) border bg-bg p-3">
        {layout.items.map((it, n) =>
          it.kind === 'fold' ? (
            it.show && (
              <div key={n} className="flex flex-col gap-1">
                <FoldBar open={!!open[n]} onToggle={() => setOpen({ ...open, [n]: !open[n] })}>
                  <span className="truncate">{it.parts.join(' · ')}</span>
                  {it.failed > 0 && <span className="shrink-0 text-danger">{t('{n} 次失败', { n: it.failed })}</span>}
                </FoldBar>
                {open[n] && (
                  <p className="pl-6 text-footnote text-subtle">{t('（展开后这里是思考、工具调用和短说明）')}</p>
                )}
              </div>
            )
          ) : (
            <Markdown
              key={n}
              className="w-full"
              teamNames={NO_TEAM}
              text={
                it.kind === 'agent'
                  ? replyText(it.msg) || it.msg.tools.map((x) => x.label).join('、')
                  : it.tools.map((k) => it.msg.tools[k]?.label ?? '').join('、') || it.msg.text
              }
            />
          ),
        )}
      </div>
    </div>
  )
}
