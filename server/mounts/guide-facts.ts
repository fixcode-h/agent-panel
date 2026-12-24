/**
 * 项目里有什么（决定 AGENTS.md 那一段指路写哪几行，shared/mounts/guide-block.ts）。
 * 只看项目自己的文件，不看这个项目在面板里怎么设的、这台电脑装了什么：同一份代码在谁的电脑上算出来都一样，
 * 不然一个人写好，另一个人打开就说「已过时」
 */
import type { GuideFacts } from '../../shared/mounts/guide-block.ts'
import { skipRule } from '../../shared/file-index/rules.ts'
import { DEFAULT_SEARCH_EXCLUDE, UE_SEARCH_EXCLUDE } from '../../shared/search-exclude.ts'
import { joinRel, readLevel, WALK_CONCURRENCY } from '../file-index/walk.ts'
import { detectVcs } from '../vcs/detect.ts'

/** 往下看几层：UE 工程常在仓库根下一层，脚本在 Content/Script 里，插件自带的再深一层 */
const DEPTH = 5
/** 最多看这么多个目录：到了就当没有，不让一个超大的仓库把打开设置页拖住 */
const MAX_DIRS = 4000

const rule = skipRule([...DEFAULT_SEARCH_EXCLUDE, ...UE_SEARCH_EXCLUDE], process.platform === 'win32')

/** 一层一层往下找，浅的先看；同一层按名字排，到上限时停在哪每次都一样 */
async function filesIn(root: string, want: (file: string, depth: number) => boolean, depth: number): Promise<boolean> {
  let level = ['']
  let seen = 0
  for (let d = 0; d < depth && level.length; d++) {
    const next: string[] = []
    for (let i = 0; i < level.length; i += WALK_CONCURRENCY) {
      if (seen >= MAX_DIRS) return false
      const dirs = level.slice(i, i + WALK_CONCURRENCY)
      seen += dirs.length
      for (const [k, lv] of (await Promise.all(dirs.map((rel) => readLevel(root, rel, rule)))).entries()) {
        if (lv?.files.some((f) => want(f, d))) return true
        next.push(...(lv?.subdirs.map((s) => joinRel(dirs[k], s)) ?? []))
      }
    }
    level = next.sort()
  }
  return false
}

export async function guideFacts(root: string): Promise<GuideFacts> {
  const [ue, lua, vcs] = await Promise.all([
    filesIn(root, (f) => /\.uproject$/i.test(f), 2),
    filesIn(root, (f) => /\.lua$/i.test(f), DEPTH),
    detectVcs(root).catch(() => undefined),
  ])
  return { ue, lua, p4: vcs?.vcs === 'p4' }
}
