/**
 * 对话里「最新的一轮回复」是哪一段：运行区（子对话、子任务、后台命令、工作流运行）挂在它下面。
 *
 * 不能直接取最后一段：用户点发送时，这条用户消息会自己成一段（task-blocks.ts 的 toBlocks），
 * 排在那一轮回复后面。此时「最后一段」是用户消息，原来那轮回复就不再算最新，
 * 运行区在 AI 说出第一句之前整块不渲染——看起来就是发送的一瞬间闪没了。
 */
export function latestTurnIndex(blocks: { kind: string }[]): number {
  // 尾部的消息段都是「刚发出去、还没回复」的内容，跳过它们继续往前找那一轮回复；
  // 遇到别的段（节点输出、工作流运行卡片）就停：那些段自己就是最后一段，运行区不往更早的轮挂
  for (let i = blocks.length - 1; i >= 0; i--) {
    const kind = blocks[i].kind
    if (kind === 'turn') return i
    if (kind !== 'msg') return -1
  }
  return -1
}

/**
 * 正在输出的是哪一轮（working 时）：最后一段，或者后面只跟着插进这一轮的用户消息的那一轮。
 *
 * 以前只认「最后一段」：用户在这一轮进行中插话（已插进当前这一轮），这条消息自己成一段排在后面，
 * 原来那轮就不算在输出了，思考过程和整轮回复被立刻折叠，实际 Agent 还在接着想、接着写。
 * inRound 判断尾部那条消息是不是还属于这一轮（插进去、排队等这一轮结束、发送中）；
 * 遇到不属于的（新起一轮的消息、没送出去的）就不算，和以前一样。
 */
export function liveTurnIndex<B extends { kind: string }>(
  blocks: B[],
  working: boolean,
  inRound: (b: B) => boolean,
): number {
  if (!working) return -1
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.kind === 'turn') return i
    if (b.kind !== 'msg' || !inRound(b)) return -1
  }
  return -1
}

/**
 * 停下来以后收尾的是哪一轮：改动卡片、本轮产出、「重新生成」挂在它下面。是最后一段，或者后面只跟着面板自己写的说明。
 *
 * 以前只认「最后一段」：面板重启时中断、没拿到用量这类说明自成一段排在回复后面，那一轮就不算最后一轮了，
 * 改动卡片整张不见，也就没处撤销。用户又说了话的不算：那是下一轮的事
 */
export function endTurnIndex<B extends { kind: string }>(blocks: B[], isNote: (b: B) => boolean): number {
  let i = blocks.length - 1
  while (i >= 0 && blocks[i].kind === 'msg' && isNote(blocks[i])) i--
  return i >= 0 && blocks[i].kind === 'turn' ? i : -1
}

/**
 * 停下来以后改动卡片挂在哪一轮下面，多数时候就是收尾的那一轮。用户又说了一句、Agent 一句没回就报错（没装、额度用完、断网）
 * 或者被停下时，卡片挂在前面那一轮下面：它改过的文件还在，卡片不见了就没处撤销。
 * isOver 判断最后那条消息是不是已经了结了（面板写的说明、没送出去的、停下后没人回的）；刚发出去的不算，那是下一轮的事
 */
export function changesTurnIndex<B extends { kind: string }>(blocks: B[], isOver: (b: B) => boolean): number {
  const tail = blocks.at(-1)
  return tail?.kind === 'msg' && !isOver(tail) ? -1 : latestTurnIndex(blocks)
}
