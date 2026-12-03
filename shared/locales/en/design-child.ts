/** 方案子对话（kind: "design"，ADR 0095）：方案、文档定稿的审阅和阶段 */
export const EN_DESIGN_CHILD: Record<string, string> = {
  方案: 'Plan',
  文档定稿: 'Final draft',
  写文档: 'Writing docs',
  方案等你确认: 'Plan awaiting your confirmation',
  方案待确认: 'Plan to confirm',
  '{stage}等你确认：{title}': '{stage} awaiting your confirmation: {title}',
  这一版已经确认过了: 'This version has already been confirmed',
  这一版已经处理过了: 'This version has already been handled',
  查看方案: 'View plan',
  '等你确认{stage}第 {n} 版': 'Waiting for you to confirm {stage} v{n}',
  '分配一个方案子对话：出方案、写设计文档，每一步等你确认':
    'Assign a design sub-conversation: it drafts a plan and design docs, and waits for your confirmation at each step',
  '<要出方案的事>': '<what needs a plan>',
  方案先确认守卫: 'Plan-first guard',
  '方案子对话：文档定稿还没被用户确认就改文件、或者写了定稿以外的文件时拒绝':
    'Design sub-conversations: blocks file edits before the final draft is confirmed, and writes to files not listed in the draft',
}
