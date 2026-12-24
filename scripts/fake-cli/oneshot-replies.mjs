/** 一次性小活怎么答：假 CLI（fake-cli.mjs）和假接口（scripts/e2e/fake-api.mjs）共用，两条路给的回答一样才好对着测 */

/** 面板自动起标题（server/tasks/title.ts）的提示：返回用户消息的第一行，不是起标题的返回 null */
export const titleFor = (input) =>
  input.startsWith('给下面这段对话起一个标题。')
    ? (input.split('## 用户\n')[1] ?? '').split('\n')[0].slice(0, 20)
    : null

export const isAssist = (input) => input.startsWith('你是「Agent 面板」里的配置助手')

/**
 * 「AI 创建」的回答：一段说明 + JSON。JSON 由用户消息里的 FAKE_JSON: 指定（一行），
 * 带 FAKE_JSON2: 时，收到「不符合要求」的重试提示后改用它，用来测试自动修正
 */
export function assistText(input) {
  const pick = (tag) => input.match(new RegExp(`${tag}:(.*)`))?.[1]?.trim()
  const json = (input.includes('不符合要求') && pick('FAKE_JSON2')) || pick('FAKE_JSON') || '{}'
  return `这是按你的要求生成的配置。\n\n\`\`\`json\n${json}\n\`\`\``
}
