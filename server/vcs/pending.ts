/**
 * 版本管理里还没提交的改动（版本管理服务，ADR 0073）：按版本管理种类登记提供者，P4、Git 在这里登记，以后接 SVN 等只加一个文件。
 * 只看 dir 下面的文件（UE 资源页传项目目录，P4 工作区常常比项目大得多）；不 fetch、不 sync，只读本地状态
 */
import path from 'node:path'
import type { PendingChanges } from '../../shared/vcs/pending.ts'
import { detectVcs, type VcsKind } from './detect.ts'
import { gitPending } from './pending-git.ts'
import { p4Pending } from './pending-p4.ts'

export type PendingProvider = (dir: string, root: string) => Promise<PendingChanges>

// 模块状态：接线，启动时登记的提供者
const providers = new Map<VcsKind, PendingProvider>([
  ['p4', p4Pending],
  ['git', gitPending],
])

/** 登记一种版本管理的取数（插件也能登记自己的） */
export function registerPendingProvider(kind: VcsKind, fn: PendingProvider) {
  providers.set(kind, fn)
}

export const normPath = (p: string) => path.resolve(p).replace(/\\/g, '/')

export async function pendingChanges(dir: string): Promise<PendingChanges> {
  const { vcs, root } = await detectVcs(dir).catch(() => ({ vcs: 'none' as const, root: dir }))
  const fn = providers.get(vcs)
  if (!fn)
    return {
      vcs,
      root: normPath(root),
      groups: [],
      note: vcs === 'none' ? '这个目录不在 Git / P4 工作区里。' : `还不支持列出 ${vcs} 里的改动。`,
    }
  try {
    return await fn(normPath(dir), normPath(root))
  } catch (e) {
    return {
      vcs,
      root: normPath(root),
      groups: [],
      note: `问 ${vcs === 'p4' ? 'P4' : 'Git'} 失败：${(e as Error).message}`,
    }
  }
}
