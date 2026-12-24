/** 英文词典的一部分，键是中文原文：额度用完、被限流、连不上后自动接上（shared/quota-resume.ts、server/tasks/quota-resume.ts、设置里的那一组、输入框上方的「临时换到」） */
export const EN_QUOTA_RESUME: Record<string, string> = {
  '{who} 额度用完': '{who} is out of quota',
  '{who} 被限流': '{who} is rate limited',
  '{who} 连不上（{why}）': "Can't reach {who} ({why})",
  '{what}，按备用顺序换成 {to} 接着做': '{what}; switched to {to} from the fallback order and continuing',
  '子任务「{title}」：{what}，之后按备用顺序改用 {to}':
    'Subtask "{title}": {what}; using {to} from the fallback order from now on',
  换过去之后执行命令前不会问你: "After the switch it won't ask before running commands",
  '跳过了 {name}：{why}': 'Skipped {name}: {why}',
  '。': '. ',
  '{what}：备用顺序里没有能接着用的，没有自动继续':
    "{what}: nothing in the fallback order can be used right now, so it didn't continue automatically",
  '{what}：不知道什么时候恢复（可能要充值），没有自动继续':
    "{what}: unknown when it resets (a top-up may be needed), so it didn't continue automatically",
  '{what}：不知道什么时候恢复，{time} 自动再试一次': '{what}: reset time unknown, will try again at {time}',
  '{what}：备用顺序里的都用过了，没有自动继续':
    "{what}: everything in the fallback order has been used, so it didn't continue automatically",
  '{what}：恢复时间太远，没有自动继续': "{what}: the reset is too far away, so it didn't continue automatically",
  '{what}：这条要求之后已经自动接了 {n} 次，不再自动接，请你处理':
    '{what}: already continued automatically {n} times since this request; stopping here, over to you',
  '{what}：预计 {time} 恢复，到点自动继续': '{what}: expected to reset at {time}; will continue automatically then',
  '到了预计恢复的时间，但「到点自动继续」已经关了，没有自动继续':
    'Reset time reached, but "Continue after reset" has been turned off, so it didn\'t continue',
  '到了预计恢复的时间，自动继续': 'Reset time reached; continuing automatically',
  '自动继续没能开始：{error}': "Automatic continue couldn't start: {error}",
  '等额度恢复 · {time} 自动继续': 'Waiting for quota · continues at {time}',
  现在继续: 'Continue now',
  额度用完或连不上: 'Out of quota or unreachable',
  到点自动继续: 'Continue after reset',
  '知道什么时候恢复时，到点接着做': 'When the reset time is known, pick up again then',
  '这一轮因为额度用完或被限流失败时，面板从报错和 Agent 报的额度窗口里读恢复时间，对话停在「等额度恢复」，到点自动继续（和点「继续执行」一样）。被限流又读不到时间时 5 分钟后再试；额度用完又读不到时间（多半要充值）就不等。每次都在对话里写一行；同一条要求之后最多自动接 6 次。默认关：继续会花钱。':
    'When a turn fails because the quota ran out or the request was rate limited, the panel reads the reset time from the error and the usage windows the Agent reports, keeps the conversation "waiting for quota", and continues automatically at that time (same as clicking "Continue"). If rate limited with no known time, it retries after 5 minutes; if the quota ran out with no known time (usually needs a top-up), it doesn\'t wait. Each step is noted in the conversation, with at most 6 automatic continues per request. Off by default: continuing costs money.',
  额度用完或限流后到点自动继续: 'Continue automatically after the quota or rate limit resets',
  换备用: 'Switch to a fallback',
  按下面的顺序换一家接着做: 'Continue on the next one in the order below',
  '加一家备用，断网或接口出错时自动换过去':
    'Add a fallback to switch to automatically when the network or the API fails',
  '额度用完、被限流、断网、接口报 5xx、一直没响应时（Agent 和面板自己的重试都用完之后），按顺序换成第一个能用的马上接着做，工作流从失败的节点接着跑。连不上时跳过同一家的别的模型；密钥无效、模型名不对、到了全局花费上限不换。换过去以后这个对话一直用备用，直到你自己换模型或点「换回去」；角色和三档不会改。每次都在对话里写一行；同一条要求之后最多自动接 6 次。默认关：继续会花钱。':
    'When the quota runs out, the request is rate limited, the network drops, the API returns 5xx or never responds (after the Agent and the panel have used up their own retries), switch right away to the first usable entry in the order and continue; a workflow picks up from the failed node. If a provider is unreachable, its other models are skipped too. An invalid key, a wrong model name or reaching the global spending cap does not trigger a switch. The conversation then stays on the fallback until you pick another model or click "Switch back"; roles and tiers are not changed. Each switch is noted in the conversation, with at most 6 automatic continues per request. Off by default: continuing costs money.',
  额度用完或连不上时换备用: 'Switch to a fallback when out of quota or unreachable',
  备用顺序: 'Fallback order',
  排在前面的先用: 'Earlier entries go first',
  加一家备用: 'Add a fallback',
  已经在备用顺序里了: 'Already in the fallback order',
  '{from} 出过问题，现在临时用 {to}': '{from} had a problem; temporarily using {to}',
  原来的供应商: 'The original provider',
  换回去: 'Switch back',
  '换回这个对话原来选的，从下一轮开始': "Go back to this conversation's own choice, starting with the next turn",
}
