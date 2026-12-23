/**
 * 子对话请主对话跑的测试脚本跑完了（ADR 0093）：主对话里插件的验证结果带着 verified.scenario，
 * 按脚本对上名下子对话还在等的请求，把结论作为一条工具结果写进子对话、叫醒它写自证。
 * 判定在 shared/bug/run-asks.ts
 */
import { randomUUID } from 'node:crypto'
import { t } from '../../shared/i18n.ts'
import { openRunAsk, runAskPrompt, settleRunAsk, type RunVerdict } from '../../shared/bug/run-asks.ts'
import type { TaskMessage } from '../../shared/schema.ts'
import { taskLog } from './log.ts'
import { freshTask, readTask } from './read.ts'
import type { TasksScope } from './scope.ts'

export async function deliverRunVerdict(s: TasksScope, parentId: string, v: RunVerdict): Promise<number> {
  if (!v.scenario.trim()) return 0
  const kids = (await s.store.list()).filter((x) => x.parentTaskId === parentId && !x.deletedAt)
  let n = 0
  for (const k of kids) {
    if (!openRunAsk(freshTask(s, k).bug, v.scenario)) continue
    // 列表里那份只有用户说的话，要往对话里加东西得取完整的
    const tk = await readTask(s, k.id)
    const ask = openRunAsk(tk?.bug, v.scenario)
    if (!tk || !ask) continue
    const e = s.live.get(k.id)
    const at = new Date().toISOString()
    const output = settleRunAsk(ask, v, at)
    // 和子对话自己调工具的结果同形：诊断报告的 quotes（kind: run）在 TaskMessage.tools[].output 里逐字核对
    const msg: TaskMessage = {
      id: randomUUID(),
      role: 'system',
      agentId: '',
      step: '',
      text: t('主对话替它跑了测试脚本 {scenario}：{result}', {
        scenario: v.scenario,
        result: v.passed ? t('通过') : t('失败'),
      }),
      tools: [{ kind: 'other', name: 'MCP', label: 'ue_gametest', detail: t('主对话代跑'), output }],
      panel: 'note',
      at,
    }
    tk.messages.push(msg)
    tk.updatedAt = at
    if (e) e.rev++
    await s.store.update(tk.id, tk)
    taskLog(tk.id, '主对话代跑的测试脚本交回', { scenario: v.scenario, passed: v.passed, run: v.run })
    n++
    void s
      .wakeConv(tk.id, runAskPrompt(ask, v), { panel: 'note', by: 'parent-run' })
      .catch(s.alertOn(tk.id, 'delivery', t('主对话跑完了测试脚本，但没能叫醒这个对话：发一条消息让它接着做')))
  }
  return n
}
