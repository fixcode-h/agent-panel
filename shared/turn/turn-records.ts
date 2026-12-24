import type { Task, TaskMessage } from '../schema.ts'

/** 改过文件的一轮：消息里的，或者撤回时截掉、还要记着的（TaskChild.cutTurns） */
export type TurnRecord = Pick<TaskMessage, 'id' | 'at' | 'turnChanges'>

type Kept = { messages?: TurnRecord[]; child?: Task['child'] }

/**
 * 一个对话记着改动的几轮，按先后排，撤回、重新生成时截掉的也在里面。
 * 「合回过没有」「还剩什么没收下」「是不是撤光了」都从这里看：只看消息的话，撤回截掉合回过的那几轮以后就当成从没合回过，
 * 单独撤一个文件会一直退到对话开始时，下次合并把父对话里收下的也带没了。
 * 改动卡片、撤销整个对话只管页面上还有的那几轮，照旧直接看消息
 */
export function turnRecords(tk: Kept): TurnRecord[] {
  const said = (tk.messages ?? []).filter((m) => m.turnChanges)
  const cut = tk.child?.cutTurns
  // 截掉的那几轮之后又说了新的：按时间插回去；时间一样的保持原来的先后
  return cut?.length ? [...cut, ...said].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) : said
}
