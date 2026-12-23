/**
 * cherry-pick 搬完后核对编译产物（.luac 这类，清单在 shared/projects/cherry-pick-assets.ts）：
 * 源文件合进目标后和来源不是同一份时，照搬过去的产物就不是从它编出来的，提交了线上跑的是旧逻辑
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { compiledSources } from '../../shared/projects/cherry-pick-assets.ts'

/** 源文件按文本比，不管换行符（p4 print 出来的和工作区里的换行符可能不同） */
const textOf = async (file: string) => (await readFile(file, 'latin1').catch(() => undefined))?.replace(/\r\n/g, '\n')

/**
 * moved 是这次搬过去的文件（相对路径），sources 是来源里改完的文本（rel → 来源那一份的绝对路径）。
 * 返回对不上的产物和它的源文件；目标里没有源文件（被跳过没搬）也算对不上
 */
export async function staleCompiled(
  target: string,
  moved: readonly string[],
  sources: ReadonlyMap<string, string>,
): Promise<{ file: string; from: string }[]> {
  const out: { file: string; from: string }[] = []
  const rels = [...sources.keys()]
  for (const file of moved) {
    for (const from of compiledSources(file, rels)) {
      if ((await textOf(path.join(target, from))) === (await textOf(sources.get(from)!))) continue
      out.push({ file, from })
      break
    }
  }
  return out
}

/** 写进搬运结果的那一段；都对得上时是空串 */
export function staleNote(stale: { file: string; from: string }[]) {
  if (!stale.length) return ''
  return [
    `注意：${stale.length} 个编译产物和目标里的源文件对不上——目标里的源文件和来源的不完全一样（目标原有的不同会留着），而产物是从来源原样搬过来的：`,
    ...stale.map((s) => `- ${s.file}（源文件 ${s.from}）`),
    '提交前要在目标工作区把它们重新编译一遍。把这一点告诉用户；有编译工具就在目标工作区编，没有就请用户编。',
  ].join('\n')
}
