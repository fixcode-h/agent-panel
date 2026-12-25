import { useState } from 'react'
import { SquareTerminal, Wrench } from 'lucide-react'
import { t } from '@shared/i18n'
import type { TaskMessage, ToolGrant } from '@shared/schema'
import { DecisionLine, GrantBadge, GrantRunRow, GrantSection } from '@/components/ui/grant-badge'
import { RowShell } from '@/components/tasks/ToolRow'
import { GrantActions, type GrantChoice } from '@/components/tasks/GrantActions'

// 示例数据（命令、工具名照真实的写，不翻译）
const at = new Date().toISOString()
const note = (id: string, title: string): TaskMessage => ({
  id,
  role: 'system',
  agentId: '',
  step: '',
  text: '',
  tools: [],
  at,
  grant: { via: 'rule', rule: 'ctool:project:export-tables', label: '自建工具「导出设计表」', title },
})
const NOTES = [
  note('g1', 'python export-excel-tables.py --excel FunctionalNPC/C_ClinkGlasses.xlsx --sheet C_ClinkGlasses'),
  note('g2', 'python export-excel-tables.py --excel FunctionalNPC/C_NpcTemplate.xlsx --sheet C_NpcTable'),
]
const DECISION: TaskMessage = {
  ...note('d1', '运行自建工具「导出设计表」？'),
  grant: {
    via: 'user',
    always: true,
    rule: 'ctool:project:export-tables',
    label: '',
    title: '运行自建工具「导出设计表」？',
  },
}
/** 拒绝并记住过的那个询问：同一条命令再来，没弹卡、没执行 */
const DENIED_NOTE: TaskMessage = {
  ...note('g3', 'npm publish --tag next'),
  grant: { via: 'rule', denied: true, rule: 'ask:0', label: '', title: 'npm publish --tag next' },
}
const DENIED_RUN: TaskMessage[] = [DENIED_NOTE, { ...DENIED_NOTE, id: 'g4' }]
const DENIED: ToolGrant = { via: 'rule', denied: true, label: '', note: 'g3' }
const GRANT: ToolGrant = { via: 'rule', label: '自建工具「导出设计表」', note: 'g1' }
const TASK = { messages: [DECISION, ...NOTES, DENIED_NOTE] }

/** 设置 → 组件里「放行小标」示例：你允许了那一行、自动允许的工具卡片（默认不带小标，下一行点开看怎么放行的）、按之前的拒绝处理的卡片、挂不上卡片时合并的一行 */
export function GrantBadgeSpecimen() {
  const [open, setOpen] = useState(true)
  const [deniedOpen, setDeniedOpen] = useState(true)
  const glyph = <Wrench className="h-3.5 w-3.5 text-(--hl-func)" />
  return (
    <div className="proc-list flex w-full flex-col">
      <DecisionLine m={DECISION} task={TASK} />
      <RowShell
        glyph={glyph}
        verb={t('自建工具')}
        title="C_NpcTemplate.xlsx"
        tail={<GrantBadge grant={{ ...GRANT, note: 'g2' }} />}
        ms={3100}
        open={false}
      />
      <RowShell
        glyph={glyph}
        verb={t('自建工具')}
        title="C_ClinkGlasses.xlsx"
        tail={<GrantBadge grant={GRANT} />}
        ms={2400}
        open={open}
        onToggle={() => setOpen(!open)}
      >
        <GrantSection grant={GRANT} task={TASK} />
      </RowShell>
      <RowShell
        glyph={<SquareTerminal className="h-3.5 w-3.5 text-danger" />}
        verb={t('运行命令')}
        title="npm publish --tag next"
        tail={<GrantBadge grant={DENIED} />}
        ms={2}
        open={deniedOpen}
        onToggle={() => setDeniedOpen(!deniedOpen)}
      >
        <GrantSection grant={DENIED} task={TASK} />
      </RowShell>
      <GrantRunRow run={DENIED_RUN} task={TASK} />
    </div>
  )
}

/**
 * 设置 → 组件里「授权卡按钮」示例：所有授权卡共用的「拒绝 / 允许」和「本对话不再询问」勾选框（用户 2026-12-17 方案 B），
 * 上面是卡片上的大小，中间是子对话行上的小号，下面是没有规则键的请求（不给勾选框）。点了只在这里显示选了什么，不发请求
 */
export function GrantActionsSpecimen() {
  const [picked, setPicked] = useState<GrantChoice | ''>('')
  const req = { rule: 'command:*', ruleLabel: '', ask: 'ask:0' }
  return (
    <div className="flex w-full flex-col gap-3">
      <GrantActions req={req} busy="" onPick={setPicked} />
      <GrantActions req={req} busy="" onPick={setPicked} compact />
      <GrantActions req={{}} busy="" onPick={setPicked} />
      <div className="text-xs text-muted-foreground" data-grant-picked={picked}>
        {picked === 'always'
          ? t('选了：允许，本对话不再询问')
          : picked === 'once'
            ? t('选了：只允许这一次')
            : picked === 'deny'
              ? t('选了：拒绝')
              : picked === 'never'
                ? t('选了：拒绝并记住这一个')
                : t('还没选')}
      </div>
    </div>
  )
}
