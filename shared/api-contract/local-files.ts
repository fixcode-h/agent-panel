/**
 * 本机目录和附件的接口契约（写法见 ./define.ts）：选目录时看目录、分支和版本管理（服务端 server/index.ts 的 /fs/*），
 * 输入框的附件和粘贴的路径（server/uploads.ts 的 /uploads/*）。
 * 查询参数 path 为空时不带，服务端按空串处理（列出快速入口）
 */
import { z } from 'zod'
import type { FileContent } from '../files.ts'
import { Attachment, type DirBranches, type DirInfo, type DirListing } from '../schema.ts'
import { endpoint, shaped } from './define.ts'

const Dir = shaped<DirInfo>(z.looseObject({ path: z.string(), exists: z.boolean(), isDir: z.boolean() }))
const Entry = z.object({ name: z.string(), path: z.string() })
/** 粘贴、拷贝后认出来的文件：from 是传进来时写的原样 */
const FromFiles = z.object({ files: z.array(Attachment.extend({ from: z.string() })) })
const Paths = z.object({ paths: z.array(z.string()) })

export const fsContract = {
  /** 查询参数 path */
  inspect: endpoint({ method: 'GET', path: '/fs/inspect', res: Dir }),
  /** 目录的版本管理类型：判断只在 Git 项目生效的设置项。查询参数 path */
  vcs: endpoint({
    method: 'GET',
    path: '/fs/vcs',
    res: z.looseObject({ vcs: z.enum(['git', 'p4', 'svn', 'none']), root: z.string() }),
  }),
  /** 本地分支，最近提交的在前。查询参数 path；不是 git 仓库时 400 */
  branches: endpoint({
    method: 'GET',
    path: '/fs/branches',
    res: shaped<DirBranches>(z.looseObject({ current: z.string().nullable(), branches: z.array(z.string()) })),
  }),
  checkout: endpoint({
    method: 'POST',
    path: '/fs/checkout',
    body: z.object({ path: z.string(), branch: z.string() }),
    res: Dir,
  }),
  /** 列一层子目录。查询参数 path，为空时从主目录开始 */
  list: endpoint({
    method: 'GET',
    path: '/fs/list',
    res: shaped<DirListing>(z.looseObject({ path: z.string(), parent: z.string().nullable(), dirs: z.array(Entry) })),
  }),
  mkdir: endpoint({
    method: 'POST',
    path: '/fs/mkdir',
    body: z.object({ parent: z.string(), name: z.string() }),
    res: z.object({ path: z.string() }),
  }),
  /** 在系统的文件管理器里打开项目目录 */
  reveal: endpoint({
    method: 'POST',
    path: '/fs/reveal',
    body: z.object({ projectId: z.string() }),
    res: z.object({ ok: z.boolean(), dir: z.string() }),
  }),
}

export const uploadsContract = {
  upload: endpoint({
    method: 'POST',
    path: '/uploads',
    body: z.object({ name: z.string(), mime: z.string(), data: z.string() }),
    res: Attachment,
  }),
  /** 在面板所在的本机弹出系统的文件选择框（取消时为空） */
  pick: endpoint({
    method: 'POST',
    path: '/uploads/pick',
    body: z.object({}),
    res: z.object({ files: z.array(Attachment) }),
  }),
  /** 粘贴进输入框的路径里哪些是本机真实存在的文件 */
  resolve: endpoint({ method: 'POST', path: '/uploads/resolve', body: Paths, res: FromFiles }),
  /** 用系统默认程序打开；reveal 时在文件夹里显示 */
  open: endpoint({
    method: 'POST',
    path: '/uploads/open',
    body: z.object({ path: z.string(), reveal: z.boolean() }),
    res: z.object({ ok: z.boolean(), revealed: z.boolean() }),
  }),
  /** 按名字、大小、修改时间在本机找回原路径；index 对应传入的第几个 */
  locate: endpoint({
    method: 'POST',
    path: '/uploads/locate',
    body: z.object({
      files: z.array(z.object({ name: z.string(), size: z.number(), mtime: z.number().optional() })),
      loose: z.boolean().optional(),
    }),
    res: z.object({ files: z.array(Attachment.extend({ index: z.number() })) }),
  }),
  /** 小文件拷一份到数据目录：只接受 pick / resolve / locate 返回过的路径 */
  copy: endpoint({ method: 'POST', path: '/uploads/copy', body: Paths, res: FromFiles }),
  /** 删掉还没发出去的附件副本 */
  discard: endpoint({ method: 'POST', path: '/uploads/discard', body: Paths, res: z.object({ ok: z.boolean() }) }),
  /** 读附件、粘贴引用的本机文件的文字内容。查询参数 path */
  rawFile: endpoint({
    method: 'GET',
    path: '/uploads/raw/file',
    res: shaped<FileContent & { dir: string }>(z.looseObject({ path: z.string(), dir: z.string() })),
  }),
}
