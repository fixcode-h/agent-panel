/**
 * 规则检查 26：面板叫醒对话只有一个入口（server/tasks/wake-conv.ts 的 wakeConv，闸门在里面）。
 * 直接调 followUp 开新一轮等于绕过闸门：用户停下的、到了用量上限的对话会被又叫起来
 * （docs/lessons/wake.md）。用户自己的操作、自己过了闸门的，在这一行或上一行写 `follow-up-ok: 原因`。
 */

/** followUp 的定义在 run.ts，接着处理排着的消息、叫醒都在 wake-conv.ts */
const HOME = new Set(['server/tasks/run.ts', 'server/tasks/wake-conv.ts'])

/** files：仓库里的文件（相对路径），read：读一个文件；返回报错的行 */
export function wakeErrors(files, read) {
  const errors = []
  for (const f of files) {
    if (!/^server\/.+\.ts$/.test(f) || /\.test\.ts$/.test(f) || HOME.has(f)) continue
    const lines = read(f).split('\n')
    lines.forEach((l, i) => {
      if (/^\s*(?:\*|\/\/)/.test(l) || !/\bfollowUp\(/.test(l)) return
      if (/follow-up-ok:\s*\S/.test(l) || /follow-up-ok:\s*\S/.test(lines[i - 1] ?? '')) return
      errors.push(
        `${f}:${i + 1} 直接调 followUp 开新一轮，绕过了叫醒闸门：改用 wakeConv 并写明来源 by（docs/lessons/wake.md）；是用户自己的操作就在上一行写 follow-up-ok: 原因：${l.trim()}`,
      )
    })
  }
  return errors
}
