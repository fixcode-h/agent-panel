import type { HookFacts } from '../../shared/hooks/index.ts'
import { detectVcs } from '../vcs/detect.ts'
import { outsideVcs, saveBaseline } from '../vcs/baseline.ts'
import { editTargets } from './guards-edit.ts'
import { shellWriteTargets } from './shell-write-targets.ts'

/**
 * 内置钩子 baseline-outside-vcs 的工具前那一步：要改的文件里版本管理外的，先拍基线（server/vcs/baseline.ts）。
 * 只在守卫都放行之后调（被拒绝的改动不会发生）；拍基线出错只少一份差异，不拦这次改动
 */
export async function baselineHook(o: { taskId: string; cwd: string; projectPath: string }) {
  const vcs = o.projectPath ? (await detectVcs(o.projectPath).catch(() => null))?.vcs : undefined
  const projectHasVcs = !!vcs && vcs !== 'none'
  return {
    before: async (facts: HookFacts) => {
      const files = [
        ...editTargets(facts),
        ...(facts.tool?.kind === 'shell' ? shellWriteTargets(String(facts.tool.input.command ?? ''), o.cwd) : []),
      ]
      const pick = outsideVcs(files, { cwd: o.cwd, projectPath: o.projectPath, projectHasVcs })
      if (pick.length) await saveBaseline(o.taskId, pick).catch(() => {})
    },
  }
}
