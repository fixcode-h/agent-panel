import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { runSegments, segHead } from '../../shared/command-scope.ts'
import { tokenize } from '../../shared/tool-gateway/search-args.ts'

/**
 * 共用文档根的模块文档删除守卫（用户 2026-12-02）：P4 / SVN 各分支共用一个文档根（ADR 0052），
 * A 分支写的模块文档到了 B 分支对不上 B 的代码，Agent（「文档」的清理、协调器或子任务自己发起的「清理过时文档」）
 * 会把它整个删掉，A 分支就丢了文档。面板的合回提醒只派清理本分支独有的（server/module-map.ts 的 branchOwn），
 * 但 Agent 自己判断要删时提示词拦不住，这里在执行前拦下，请用户在放行卡上确认后才删（request_override，ADR 0070）。
 *
 * 只认得出来的删除写法：rm / rmdir / del / rd / Remove-Item / unlink、git rm、p4 delete、svn delete，
 * 脚本里的 shutil.rmtree / os.remove / fs.rm 这类，以及补丁里的「*** Delete File:」；认不出的不猜，宁可漏不错拦。
 * 不是共用文档根（Git、项目内 docs）时不装（调用方不给 docs）
 */

export interface SharedDocs {
  /** 共用文档根 */
  root: string
  /** 当前分支 */
  branch: string
}

/** 删文件的程序（segHead 已转小写、去掉 .exe） */
// 模块状态：常量，加载后不改
const DELETE_HEADS = new Set(['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri', 'unlink', 'trash'])
/** 带子命令的删除：git rm、p4 delete、svn delete / rm / remove */
const SUB_DELETE: Record<string, RegExp> = {
  git: /^rm$/,
  p4: /^delete$/,
  svn: /^(?:delete|del|remove|rm)$/,
}
/** 脚本里删文件、删目录的调用 */
const SCRIPT_DELETE =
  /\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir|removedirs)|fs\.(?:rm|rmdir|unlink)(?:Sync)?|rmSync|unlinkSync|rimraf|Remove-Item)\b/i
/** 补丁里删文件（Codex 的 apply_patch） */
const PATCH_DELETE = /\*\*\* Delete File:\s*([^\n\r]+)/g

const inside = (dir: string, p: string) => {
  const r = path.relative(path.resolve(dir), path.resolve(p))
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

/** 一段命令是不是删除；是的话返回它的参数（不含开关） */
function deleteArgs(seg: string): string[] | undefined {
  const toks = (tokenize(seg) ?? []).map((t) => t.v)
  const head = segHead(seg)
  let args: string[] | undefined
  if (DELETE_HEADS.has(head)) args = toks.slice(1)
  else if (SUB_DELETE[head]) {
    // 跳过全局开关（git -C 目录、p4 -c client 这种带值的按一个值算）找子命令
    let i = 1
    while (i < toks.length && toks[i].startsWith('-')) i += /^-[cCudpP]$/.test(toks[i]) ? 2 : 1
    if (SUB_DELETE[head].test(toks[i] ?? '')) args = toks.slice(i + 1)
  }
  return args?.filter((a) => !a.startsWith('-') || /^-[A-Za-z]:/.test(a))
}

/** 脚本删除时，命令里像路径的片段（盘符或 / 开头的、带分隔符的相对路径）：引号嵌套没法按 shell 切，按形状找 */
const pathLike = (s: string) =>
  [...s.matchAll(/[A-Za-z]:[\\/][^\s"'`)]+|\/[^\s"'`)]+|[\w.-]+(?:[\\/][\w.-]+)+/g)].map((m) => m[0])

/** 这次调用要删的、在共用文档根 modules/ 下的路径（相对文档根） */
export function sharedDocDeletes(docs: SharedDocs, cwd: string, facts: HookFacts): string[] {
  const tool = facts.tool
  if (!tool) return []
  const cands: string[] = []
  if (tool.kind === 'shell') {
    const cmd = String(tool.input.command ?? '')
    for (const seg of runSegments(cmd)) cands.push(...(deleteArgs(seg) ?? []))
    if (SCRIPT_DELETE.test(cmd)) cands.push(...pathLike(cmd))
  } else if (tool.kind === 'edit') {
    for (const m of JSON.stringify(tool.input).replace(/\\n/g, '\n').matchAll(PATCH_DELETE))
      cands.push(m[1].trim().replace(/\\\\/g, '\\'))
  }
  const modules = path.join(docs.root, 'modules')
  const out = new Set<string>()
  for (const c of cands) {
    const abs = path.resolve(cwd, c.replace(/[/\\]\*+$/, ''))
    if (inside(modules, abs)) out.add(path.relative(docs.root, abs).replace(/\\/g, '/') || '.')
  }
  return [...out]
}

/**
 * 共用文档根里删模块文档：拦下，交代先看「分支」列表——别的分支也有的只摘掉本分支，
 * 确实只有本分支有、或用户要删的，调 request_override 请用户在卡片上确认（放行提示由 gateDeny 附上）
 */
export function sharedDocDeleteDeny(docs: SharedDocs | undefined, cwd: string, facts: HookFacts): string {
  if (!docs) return ''
  const hits = sharedDocDeletes(docs, cwd, facts)
  if (!hits.length) return ''
  return `【面板】要删的 ${hits.slice(0, 6).join('、')}${hits.length > 6 ? ` 等 ${hits.length} 处` : ''} 是各分支共用文档根里的模块文档（当前分支「${docs.branch}」）：本分支找不到源码不代表别的分支也没有，删了别的分支就丢了文档。先看它 README 元数据头的「- 分支：」——列了别的分支的不删，只把「${docs.branch}」从列表里去掉，并在「## 分支差异」写一句本分支没有它；没写分支的（来源不明）也不删，在结果里列出来交给用户决定。确实只有本分支有这个模块、或者用户要删，就调 request_override（gate 填 "shared-doc-guard"，reason 写模块名、记录的分支和为什么判定可以删）请用户在卡片上确认，用户同意后再删同一个路径；你是子任务、请不了确认时，把要删的列进结果交回。`
}
