/**
 * 「版本管理里还没提交的改动」的契约（版本管理服务，ADR 0073）：P4 按变更列表分组、Git 按已暂存 / 未暂存 / 未跟踪分组。
 * 取数在 server/vcs/pending.ts（按版本管理种类登记的提供者），插件（UE 资源页左栏「版本管理」）和面板共用这一份形状
 */
import { z } from 'zod'

export const PendingFileSchema = z.object({
  /** 绝对路径，斜杠统一成 / */
  path: z.string(),
  /** P4：edit / add / delete / move/add…；Git：edit / add / delete / rename / untracked */
  action: z.string(),
  add: z.number().optional(),
  del: z.number().optional(),
  /** P4：本地版本落后于库里（have < head） */
  behind: z.boolean().optional(),
  have: z.number().optional(),
  head: z.number().optional(),
  /** P4：同步到了别人提交的新版本、还没 resolve，提交前要先 resolve；之后别人又提交一版时和 behind 同时有 */
  unresolved: z.boolean().optional(),
  /** P4：别的 client 也打开着（user@client） */
  others: z.array(z.string()).optional(),
  /** 没法合并的文件（P4 的 headType 是 binary 一类） */
  binary: z.boolean().optional(),
  /** P4 的 depot 路径 */
  depot: z.string().optional(),
})
export type PendingFile = z.infer<typeof PendingFileSchema>

export const PendingGroupKind = z.enum(['default', 'changelist', 'staged', 'unstaged', 'untracked'])

export const PendingGroupSchema = z.object({
  /** P4：default 或变更列表号；Git：staged / unstaged / untracked */
  id: z.string(),
  kind: PendingGroupKind,
  /** P4 变更列表描述的第一行 */
  desc: z.string().optional(),
  /** P4：这个变更列表里有搁置的文件 */
  shelved: z.boolean().optional(),
  files: z.array(PendingFileSchema),
})
export type PendingGroup = z.infer<typeof PendingGroupSchema>

export const PendingChangesSchema = z.object({
  vcs: z.enum(['p4', 'git', 'svn', 'none']),
  /** 工作区根目录 */
  root: z.string(),
  /** P4 的 client 名、Git 的分支名 */
  label: z.string().optional(),
  groups: z.array(PendingGroupSchema),
  /** 文件太多只列了前这么多个 */
  truncated: z.number().optional(),
  /** 问版本管理失败、不支持这种版本管理时的说明（中文，原样给用户看） */
  note: z.string().optional(),
})
export type PendingChanges = z.infer<typeof PendingChangesSchema>

/** 一次最多列这么多个文件：再多界面也翻不过来，P4 一次 fstat 也慢 */
export const PENDING_FILES_MAX = 3000
