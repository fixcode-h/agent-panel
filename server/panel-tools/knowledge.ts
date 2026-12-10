/**
 * 旧的教训、经验工具名（project_lessons / record_lesson / project_experience / record_experience）：
 * ADR 0066 起由 knowledge_lookup / knowledge_record 取代，过渡期已过（2026-12-10 梳理 D1）。
 * 不再列出，老会话里模型凭记忆直接调时说清楚改用哪个，不悄悄吞掉。
 */
import { text, type PanelTool } from './types.ts'

const retired = (name: string, instead: string): PanelTool => ({
  name,
  when: () => false,
  call: () => text(`${name} 已下线：改用 ${instead}`, true),
})

export const RETIRED_KNOWLEDGE_TOOLS: PanelTool[] = [
  retired('project_lessons', 'knowledge_lookup'),
  retired('project_experience', 'knowledge_lookup'),
  retired('record_lesson', 'knowledge_record（kind: "lesson"）'),
  retired('record_experience', 'knowledge_record（kind: "experience"）'),
]
