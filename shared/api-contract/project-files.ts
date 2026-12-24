/**
 * 项目文件浏览页的接口契约（写法见 ./define.ts；服务端 server/files 的 /project-files/:projectId/*）：
 * 按层列目录、按名字和内容搜索、读写文件、新建 / 改名 / 删除、和 git 比差异。
 * 图片按原图看的 /raw 给 <img> 用，不走这里。对话目录里的同一套在 ./task-views.ts
 */
import { z } from 'zod'
import type { ContentSearch, DirLevel, FileContent, FileDiff, FileTree, NameSearch } from '../files.ts'
import { endpoint, shaped } from './define.ts'

/** 磁盘上做好了、只是没记进 P4 时给用户看的一句（提交前要自己补上） */
const untracked = z.string().optional()
/** 写文件、新建文件的结果：写完之后的大小 */
const Written = z.looseObject({ path: z.string(), size: z.number(), untracked })
const Path = z.looseObject({ path: z.string() })

export const projectFilesContract = {
  /** 输入框「@」选文件：按名字找项目里的文件；查询参数 q */
  mention: endpoint({ method: 'GET', path: '/projects/:projectId/files', res: z.array(z.string()) }),
  /** 项目的目录、分支和是不是 git 仓库（文件按层读） */
  tree: endpoint({
    method: 'GET',
    path: '/project-files/:projectId',
    res: shaped<FileTree>(z.looseObject({ dir: z.string(), isGit: z.boolean() })),
  }),
  /** 列一层；查询参数 path、refresh=1（不用缓存的状态） */
  level: endpoint({
    method: 'GET',
    path: '/project-files/:projectId/list',
    res: shaped<DirLevel>(z.looseObject({ dir: z.string(), path: z.string(), entries: z.array(z.looseObject({})) })),
  }),
  /** 查询参数 mode=name、q */
  searchNames: endpoint({
    method: 'GET',
    path: '/project-files/:projectId/search',
    res: shaped<NameSearch>(z.looseObject({ files: z.array(z.looseObject({})) })),
  }),
  /** 查询参数 mode=content、q */
  searchContent: endpoint({
    method: 'GET',
    path: '/project-files/:projectId/search',
    res: shaped<ContentSearch>(z.looseObject({})),
  }),
  /** 在系统的文件管理器里打开；查询参数 path，空的打开项目目录 */
  reveal: endpoint({
    method: 'POST',
    path: '/project-files/:projectId/reveal',
    res: z.looseObject({ ok: z.boolean(), dir: z.string() }),
  }),
  /** 查询参数 path */
  content: endpoint({
    method: 'GET',
    path: '/project-files/:projectId/content',
    res: shaped<FileContent>(
      z.looseObject({ path: z.string(), exists: z.boolean(), content: z.string(), truncated: z.boolean() }),
    ),
  }),
  /** 保存：编码和换行按项目设置；mtime 是读的时候的修改时间，对不上说明别处改过 */
  write: endpoint({
    method: 'PUT',
    path: '/project-files/:projectId/content',
    body: z.object({ path: z.string(), content: z.string(), mtime: z.string().optional() }),
    res: Written,
  }),
  /** 新建文件；同名时只有 overwrite 才改写。parents：缺的中间目录一并建好 */
  create: endpoint({
    method: 'POST',
    path: '/project-files/:projectId/new',
    body: z.object({
      dir: z.string(),
      name: z.string(),
      content: z.string(),
      parents: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    }),
    res: Written,
  }),
  mkdir: endpoint({
    method: 'POST',
    path: '/project-files/:projectId/mkdir',
    body: z.object({ dir: z.string(), name: z.string() }),
    res: Path,
  }),
  rename: endpoint({
    method: 'POST',
    path: '/project-files/:projectId/rename',
    body: z.object({ path: z.string(), name: z.string() }),
    res: Path.extend({ untracked }),
  }),
  /** 文件直接删，目录必须为空 */
  remove: endpoint({
    method: 'POST',
    path: '/project-files/:projectId/delete',
    body: z.object({ path: z.string() }),
    res: z.looseObject({ ok: z.literal(true), untracked }),
  }),
  /** 和 git 比一个文件；查询参数 path */
  diff: endpoint({
    method: 'GET',
    path: '/project-files/:projectId/diff',
    res: shaped<FileDiff>(z.looseObject({ path: z.string(), diff: z.string(), git: z.boolean() })),
  }),
}
