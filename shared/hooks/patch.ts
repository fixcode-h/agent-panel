/** 补丁（apply_patch）头上写着哪些文件：它没有单独的路径参数，工具前后的钩子要知道动哪几个、哪个改名成哪个 */

const texts = (input: Record<string, unknown>) => Object.values(input).filter((v): v is string => typeof v === 'string')

/** 「*** Add/Update/Delete File: 路径」里的；改名的新名字在下一行「*** Move to: 路径」，它也是要写的文件 */
export const patchPaths = (input: Record<string, unknown>) =>
  texts(input).flatMap((v) =>
    [...v.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1].trim()),
  )

/** 补丁里改名的：「*** Update File: 原来的」紧跟着「*** Move to: 新的」 */
export const patchMoves = (input: Record<string, unknown>) =>
  texts(input).flatMap((v) =>
    [...v.matchAll(/^\*\*\* Update File: (.+)\r?\n\*\*\* Move to: (.+)$/gm)].map((m) => ({
      from: m[1].trim(),
      to: m[2].trim(),
    })),
  )
