import { z } from 'zod'
import type { AgentParam } from './schema.ts'

/**
 * P4 / SVN 项目的文档根放哪（用户 2026-10-31 定的）：项目设置里「文档」角色的「文档根」是下拉选择，只在 P4 项目里显示，
 * 两个选项：项目外层同级 ProjectDoc 下的 docs（默认），或项目目录下的 docs。
 * Git 和没有版本管理的项目不受影响，仍按已有 docs/ 或项目下的 docs，也不能设置。
 *
 * 文档根在项目目录外时，写进去的文档只落盘：不 p4 add / edit、不放进任何 changelist，SVN 也不 svn add。
 * 外面的 docs 常常和项目在同一个 P4 工作区里，Agent 照「修改前先 p4 edit / add」的习惯会把文档也纳进来，
 * 混进按类型分的 [Other] changelist（用户反馈过）。
 */
/** 「文档」角色上的「文档根」下拉（原来是手填的文本参数，同一个 key 直接改成下拉） */
export const DOC_PLACE_KEY = 'docRoot'
export const DOC_PLACE_SIBLING = '项目外层同级 ProjectDoc/docs'
export const DOC_PLACE_INSIDE = '项目内 docs'
export const DOC_PLACES = [DOC_PLACE_SIBLING, DOC_PLACE_INSIDE]

/** 项目设置和提示词用到的文档组信息 */
export interface DocGroupView {
  key: string
  root: string
  manual: boolean
  /** 当前分支 */
  branch: string
  /** 分支怎么认出来的：项目设置里填的、版本管理（P4 stream、SVN 分支）、项目目录上一级的名字 */
  branchSource: 'manual' | 'vcs' | 'folder'
  /** 版本管理认出来的分支名（认不出时没有）：项目设置里填了别的名字时也显示，方便对照 */
  probed?: string
  branchDir: string
  /** 组里的分支：名字和项目目录 */
  branches: { name: string; path: string }[]
  /** 还没合并的冲突文件（相对文档根），「文档」合并完删掉 .from- 文件后就不再列 */
  conflicts: string[]
  /** 合并旧文档根时出的错 */
  errors: string[]
}

/** 项目设置里手填分支名（PUT /project-docs/:id/doc-group/branch）：空串回到自动认 */
export const DocGroupBranchBody = z.object({ name: z.string().trim().max(120) })

/** 文档根只对这几种版本管理按「文档位置」走 */
export type DocVcs = 'p4' | 'svn'
export const isDocVcs = (vcs: string | undefined): vcs is DocVcs => vcs === 'p4' || vcs === 'svn'

/** 面板算好的文档根：交给提示词，所有角色用同一个，不各自按规则猜 */
export interface DocRootInfo {
  vcs: DocVcs
  /** 文档根的完整路径 */
  root: string
  /** 在项目目录外：写进去的文档不做版本管理操作 */
  outside: boolean
  place: string
  /**
   * 这个项目所在的分支（项目外的文档根由同一工程的各分支共用时才有，见 server/docs/group.ts）：
   * 项目设置里填的、版本管理认出来的（P4 stream、SVN 分支），都没有时取项目目录上一级的目录名
   */
  branch?: string
  /** 只属于这个分支的记录（p4change 台账、worklog）放的目录：<文档根>/branches/<分支> */
  branchDir?: string
  /** 合并各分支旧文档时内容不同、另存成 .from-<分支> 的文件（相对文档根），等「文档」合并 */
  conflicts?: string[]
}

/**
 * 同一工程的各分支怎么认（用户 2026-11-05 定的「按项目文件夹区分」）：P4 / SVN 的分支常见布局是
 * <根>/<分支>/<项目文件夹>，比如 D:/P4/Main/Game 和 D:/P4/Dev/Game。项目文件夹名相同、
 * 分支目录在同一个上级下的项目算同一个工程，共用一个文档根；分支名就是项目目录上一级的目录名。
 */
export function docGroupKey(projectPath: string, vcs: DocVcs) {
  const branchDir = parentDir(projectPath)
  return `${vcs}:${norm(parentDir(branchDir))}/${baseName(projectPath).toLowerCase()}`
}

/** 项目所在分支的名字：项目目录上一级的目录名；项目就在根目录下时用项目文件夹名 */
export function branchNameOf(projectPath: string) {
  const up = parentDir(projectPath)
  return baseName(up) || baseName(projectPath)
}

/** 分支名用作目录名：去掉文件名里不能有的字符 */
export const branchDirName = (branch: string) => branch.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'default'

/** 路径最后一段（不带分隔符） */
export function baseName(p: string) {
  const b = trimEnd(p)
  const i = Math.max(b.lastIndexOf('/'), b.lastIndexOf('\\'))
  const last = i < 0 ? b : b.slice(i + 1)
  return /^[A-Za-z]:$/.test(last) || last === '' ? '' : last
}

const SEP = /[\\/]+/

/** 去掉末尾的分隔符，保留原来的分隔符风格（Windows 路径在浏览器里也要能算） */
function trimEnd(p: string) {
  const s = p.trim()
  const out = s.replace(/[\\/]+$/, '')
  // 根目录（/、C:\）本身不能再去
  return out === '' || /^[A-Za-z]:$/.test(out) ? s : out
}

const sepOf = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/')

const isAbsolute = (p: string) => /^([A-Za-z]:[\\/]|[\\/])/.test(p)

/** 拼路径：相对路径接在 base 后面，绝对路径原样用 */
export function joinPath(base: string, rel: string) {
  const r = rel.trim()
  if (!r || isAbsolute(r)) return trimEnd(r)
  const b = trimEnd(base)
  const parts = r.split(SEP).filter((x) => x && x !== '.')
  const out = b.split(SEP)
  // 根目录（/、C:\）拆出来末尾是空串，去掉免得拼出双分隔符
  if (out.length > 1 && out[out.length - 1] === '') out.pop()
  for (const x of parts) {
    if (x === '..') {
      if (out.length > 1) out.pop()
    } else out.push(x)
  }
  return out.join(sepOf(base))
}

/** 上一级目录；已经是根目录时返回自己 */
export function parentDir(p: string) {
  const b = trimEnd(p)
  const i = Math.max(b.lastIndexOf('/'), b.lastIndexOf('\\'))
  if (i < 0) return b
  const up = b.slice(0, i)
  if (!up) return b.slice(0, 1)
  return /^[A-Za-z]:$/.test(up) ? `${up}${b[i]}` : up
}

/** 比较路径用：统一分隔符；Windows 路径（带盘符）不分大小写 */
export function norm(p: string) {
  const s = trimEnd(p).replace(/[\\/]+/g, '/')
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s
}

/** child 是不是 dir 本身或在 dir 里面 */
export function isInside(child: string, dir: string) {
  const c = norm(child)
  const d = norm(dir)
  return c === d || c.startsWith(d.endsWith('/') ? d : `${d}/`)
}

/**
 * 按下拉选的文档根算 P4 / SVN 项目的文档根：项目外就是 <项目上一级>/ProjectDoc/docs，项目内就是 <项目>/docs。
 * 以前的选项「项目同级 docs」也按项目外算（选项改名后旧设置不用重选）
 */
export function vcsDocRoot(projectPath: string, place: string) {
  return place === DOC_PLACE_INSIDE
    ? joinPath(projectPath, 'docs')
    : joinPath(parentDir(projectPath), 'ProjectDoc/docs')
}

/**
 * 文档角色的「文档根」下拉加上项目目录和版本管理，算出这个项目的文档根；Git / 没有版本管理时不算。
 * 下拉以外的旧值（以前手填的路径）按默认的项目外算；旧版另一个参数 docPlace 选了项目内的也认
 */
export function resolveDocRoot(
  projectPath: string,
  vcs: string | undefined,
  values: { docRoot?: unknown; docPlace?: unknown },
): DocRootInfo | undefined {
  if (!projectPath.trim() || !isDocVcs(vcs)) return undefined
  const inside = values.docRoot === DOC_PLACE_INSIDE || values.docPlace === DOC_PLACE_INSIDE
  const place = inside ? DOC_PLACE_INSIDE : DOC_PLACE_SIBLING
  const root = vcsDocRoot(projectPath, place)
  return { vcs, root, outside: !isInside(root, projectPath), place }
}

/** 只对某些版本管理显示的参数：「文档根」下拉只在 P4 项目里显示（用户定的：P4 项目才可以设置） */
const VCS_ONLY: Record<string, string[]> = { [DOC_PLACE_KEY]: ['p4'] }

/** 项目设置里这个项目该显示的角色参数（工作流暴露项按它指向的参数判断，见 exposesForVcs） */
export function paramsForVcs(params: AgentParam[], vcs: string) {
  return params.filter((p) => !VCS_ONLY[p.key] || VCS_ONLY[p.key].includes(vcs))
}

/** 工作流暴露项里指向「文档根」的那一项：同样只在 P4 项目里显示 */
export function exposesForVcs<T extends { target: string; targetId: string }>(exposes: T[], vcs: string) {
  return exposes.filter((e) => e.target !== 'agent' || !VCS_ONLY[e.targetId] || VCS_ONLY[e.targetId].includes(vcs))
}

/** 写进提示词的一段：文档根在哪，在项目外时不做版本管理操作 */
export function docRootText(d: DocRootInfo | undefined) {
  if (!d) return ''
  const name = d.vcs === 'p4' ? 'P4' : 'SVN'
  const why = `项目设置里「文档」角色的文档根：${d.place}`
  const ops =
    d.vcs === 'p4'
      ? '不 p4 add / edit / reconcile，不放进任何 changelist（default 和按类型分的 pending 都不放），分 changelist 时也不列它们'
      : '不 svn add / delete，不列进这次要纳管的改动'
  const rule = d.outside
    ? `它在项目目录外面：写进去的文档只落盘，${ops}。改动清单、交接和总结里把这些文档单独列成「项目外文档（不纳入版本管理）」。`
    : `它在项目目录里面：文档和代码一样按 ${name} 的规则纳入版本管理。`
  return `## 文档根
这是 ${name} 项目，文档根是 \`${d.root}\`（${why}）。所有项目文档（模块说明、设计、ADR、Bug 记录、worklog、openspec）都写在它下面，不另找位置。${rule}${branchText(d)}`
}

/** 各分支共用文档根时补的一段：哪些按分支分开放、模块文档怎么标分支 */
function branchText(d: DocRootInfo) {
  if (!d.branch || !d.branchDir) return ''
  return `

同一工程的各个分支共用这个文档根，当前分支是「${d.branch}」。
- 模块说明、ADR、技术文档、Bug 记录、openspec、项目教训各分支共用，直接写在文档根下。
- 只属于这个分支的记录（p4change 台账、worklog）写在 \`${d.branchDir}\` 下，不写到文档根的同名目录里。
- 模块文档元数据头的「- 分支：」是列表，记哪些分支有这个模块（如「- 分支：Main、Dev」）。写或改模块文档、按本分支代码核对过时，把「${d.branch}」加进列表，别的分支保留不删（没有这一行就补在「更新」前面）。
- 「分支」里没有「${d.branch}」的模块文档是别的分支写的：照常引用，用到的部分先拿本分支的代码核对，只改和本分支不一致的地方；两个分支在这个模块上确实不同时，在 README 里加一节「## 分支差异」写清楚，不各写一份。
- 本分支找不到某个模块的源码，不等于模块删了（可能只在别的分支上有）：列表里还有别的分支的，不删目录，只把「${d.branch}」从列表里去掉，并在「## 分支差异」写一句本分支没有它；没写「分支」的（来源不明）不删；只列了「${d.branch}」的才算真删了。删模块文档目录时面板会拦下、请用户在卡片上确认。`
}

/**
 * Git / 没有版本管理的项目也要说清文档根（2026-11-03 真实 API 实测）：以前只给 P4 / SVN 项目这一段，
 * Git 项目里「文档」按自己的参数（项目外同级 ProjectDoc/docs，本来只对 P4 有意义）写到了项目外，
 * 面板却去项目里的 docs/ 找模块文档，「先建文档」就一直拦着。文档根和面板查文档用同一个算法（server/module-map.ts 的 docRootOf）
 */
export function plainDocRootText(root: string | undefined) {
  if (!root) return ''
  return `## 文档根
文档根是 \`${root}\`，在项目目录里，随代码一起纳入版本管理。所有项目文档（模块说明、设计、ADR、Bug 记录）都写在它下面，模块文档是 \`${root}/modules/<模块>/README.md\`；不写到项目目录外，「文档」角色的「文档根」参数只对 P4 项目有效。`
}

/** P4 分 changelist 的规则里补一句：项目外文档根里的文件不纳管 */
export function p4DocsSkip(d: DocRootInfo | undefined) {
  return d?.outside
    ? `文档根 \`${d.root}\` 在项目目录外：里面的文档不 p4 edit / add、不放进任何 changelist，分 changelist 时也不列。\n`
    : ''
}
