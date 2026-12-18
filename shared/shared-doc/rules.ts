/**
 * 给面板外的 Agent 用的通用约定（ADR 0108）：默认值从内置角色「通用约束」里取跨 Agent 都成立的部分。
 * 「通用约束」是写给面板里的对话的，里面有面板的工具、授权卡、父子对话：整节讲面板的丢掉，
 * 其余各节里提到面板的行丢掉，丢掉后缺了开头的几节补一句通用的说法。
 * 用户在「挂载到 Agent」页可以改成自己的；改过以后内置的更新不再跟进
 */
import { BUILTIN_AGENTS } from '../builtin/agents.ts'
import { scanPanelTools } from '../skills/portability.ts'

/** 整节都是面板里的做法（工具怎么选、回合怎么结束、技能从哪来） */
const DROP_SECTIONS: readonly string[] = ['工具选择', '回合怎么推进', '技能来源']
/** 行里出现这些就是面板里的做法 */
const PANEL_WORD = /面板|「涉及的代码」|授权卡|子对话|父对话|子 Agent|子任务|工作流|MCP|「授权情况」|「版本控制」角色/
/** 丢掉面板的行之后，这几节补在节首的通用说法 */
const LEAD: Record<string, string> = {
  语言: '回复正文和思考过程用用户使用的语言；代码、标识符、命令、日志和报错原文保持原样不翻译。',
  提问: '需要用户决定时每轮优先只问一个影响决策的问题：第一句就是要用户定的那件事，再用一两句说为什么要问，给出几个选项和你推荐的那个。',
  搜索范围: '大工程不能一上来全仓扫：先定位目录，再在最小范围里搜，每层搜不到才扩大一级。',
  安全边界:
    'push、PR、改远端、发布、P4 submit、同步整个工作区、切换分支或 client、破坏性清理都算对外操作，用户明确授权后才做。',
}

const isPanelLine = (line: string) => PANEL_WORD.test(line) || scanPanelTools(line).panel.length > 0

/** 从一份「通用约束」正文里取出面板外也成立的部分 */
export function sharedPartOf(rules: string): string {
  const out: string[] = []
  let skip = false
  for (const line of rules.split(/\r?\n/)) {
    const h2 = /^## (.+)$/.exec(line)
    const h3 = /^### (.+)$/.exec(line)
    if (h2) {
      skip = DROP_SECTIONS.includes(h2[1].trim())
      if (skip) continue
      out.push('', line)
      const lead = LEAD[h2[1].trim()]
      if (lead) out.push(lead)
      continue
    }
    // 小节标题讲的是面板里的角色（子对话……）时整个小节丢掉，到下一个标题为止
    if (h3) skip = isPanelLine(line)
    if (skip || isPanelLine(line)) continue
    out.push(line)
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 默认的通用约定 */
export const sharedRulesTemplate = () =>
  sharedPartOf(BUILTIN_AGENTS.find((a) => a.key === 'rules')?.agent.instructions ?? '')
