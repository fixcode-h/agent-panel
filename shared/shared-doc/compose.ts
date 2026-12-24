/**
 * 面板目录里给面板外 Agent 读的 AGENTS.md（ADR 0108、0113）：通用约定，用户自己的全局说明，
 * 技能没挂成原生技能的 Agent 再加一份技能目录（写每个技能现在所在的真实路径，用得上时自己去读 SKILL.md）
 */
export interface SharedSkill {
  name: string
  /** 什么时候用 */
  when: string
  /** SKILL.md 的完整路径（/ 分隔） */
  path: string
}

/** 文件开头的说明：面板启动的对话已经带着这些内容，不用再读一遍 */
export const SHARED_DOC_HEAD = `# Agent 面板的通用约定

这份文件由 Agent 面板生成，给不经面板启动的 Agent 用，不要手改（在面板「设置 → Agent → 挂载到 Agent」里改）。
如果你的系统提示词里写着你在 Agent 面板里运行，跳过这份文件：面板已经把这些内容带给你了。`

/** own 是用户自己写的全局说明（设置「说明与技能」，选了带给这个 Agent 的才有） */
export function composeSharedDoc(body: string, skills: SharedSkill[], own = ''): string {
  const parts = [SHARED_DOC_HEAD]
  if (body.trim()) parts.push(body.trim())
  if (own.trim()) parts.push(`# 用户自己写的说明\n\n和上面的约定不一致时以这里为准。\n\n${own.trim()}`)
  if (skills.length)
    parts.push(
      [
        '## 技能',
        '',
        '下面的技能默认不加载。任务符合「什么时候用」时，先读对应的 SKILL.md，再按里面的规则做；技能里引用的相对路径相对它自己的目录。',
        '技能目录里的 panel.md 和 panel/ 只对 Agent 面板里的对话有效，不用读。',
        '',
        ...skills.map((s) => `- \`${s.name}\`：${s.when}\n  ${s.path}`),
      ].join('\n'),
    )
  return `${parts.join('\n\n')}\n`
}
