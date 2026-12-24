/**
 * 三个自动保护各自怎么判断（ADR 0115）：和面板对话里的钩子（server/hooks/dispatch.ts）用同一份实现，这里只接线。
 * 叫什么、说什么在 shared/mounts/guards.ts；谁勾了、限时、几个的回答怎么合在 ./index.ts
 */
import { randomUUID } from 'node:crypto'
import { getCli } from '../../../shared/clis.ts'
import { GUARD_MS, GUARD_P4_MS } from '../../../shared/external/hook.ts'
import { externalName } from '../../../shared/external/ids.ts'
import type { BeforeEndDecision, BeforeEndInput, HookAnswer, HookFacts } from '../../../shared/hooks/index.ts'
import type { GuardId } from '../../../shared/mounts/guards.ts'
import type { Agent, Project } from '../../../shared/schema.ts'
import { classifyCall } from '../../../shared/tool-gateway/classify.ts'
import { knowledgePush } from '../../hooks/knowledge-push.ts'
import { p4AutoOpenIn } from '../../hooks/p4-open.ts'
import { projectKnowledge } from '../../knowledge/for-project.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { isP4 } from '../../tasks/helpers.ts'
import { verifyToolsOf } from '../../tool-gateway/for-call.ts'
import { openVerify } from '../../tool-gateway/verify/index.ts'

export interface GuardCtx {
  /** ext-<cli>-<会话号>，当 taskId 用 */
  ownerId: string
  cli: string
  project: Project
  agents: Agent[]
}

/**
 * 一个会话一份，Stop 之后重建：签出过哪些、还没检查的那一批都记在里面。
 * facts 里的文件都已经是绝对路径，命令里的相对路径按 facts.cwd 算；判断「在不在项目里」一律按项目根
 */
export interface Guard {
  /** denied：这次会不会被签出拦下（拦下的文件没有改成） */
  before?: (f: HookFacts, denied: Promise<boolean>) => Promise<HookAnswer>
  after?: (f: HookFacts) => Promise<HookAnswer>
  beforeEnd?: (i: BeforeEndInput) => Promise<BeforeEndDecision>
}

/** 检查自己的限时比保护的短一截：到点停下来说「还有几个没查」，好过整个丢掉 */
const VERIFY_SEC = GUARD_MS.verify / 1000 - 5

/** 检查说过的别人的报错、工具自己的毛病：每次 Stop 都重建保护，这个要留着，不然每一轮结束都为同一批别人的报错拦一次 */
const told = taskMap<Set<string>>('external.hook 改完检查说过的')

/** 返回 undefined：这个项目用不上（不是 P4 项目） */
export const GUARDS: Readonly<Record<GuardId, (c: GuardCtx) => Promise<Guard | undefined>>> = {
  'p4-open': async (c) => {
    if (!(await isP4(c.project.path))) return undefined
    const p4 = await p4AutoOpenIn(c.project.path, c.ownerId, false, GUARD_P4_MS)
    return {
      before: async (f) => {
        const a = await p4.before(f)
        return a.deny ? { deny: true, reason: a.deny } : { context: a.context }
      },
      after: async (f) => ({ context: await p4.after(f) }),
    }
  },

  verify: async (c) => {
    const spec = getCli(c.cli)?.hooks
    const turn = randomUUID().slice(0, 8)
    const said = told.get(c.ownerId) ?? new Set<string>()
    told.set(c.ownerId, said)
    const gate = openVerify({
      told: said,
      base: () => ({
        projectId: c.project.id,
        taskId: c.ownerId,
        taskTitle: externalName(c.ownerId),
        turn,
        cli: c.cli,
      }),
      deps: {
        where: { projectId: c.project.id, root: c.project.path },
        tools: () => verifyToolsOf(c.project.id),
        budgetSec: VERIFY_SEC,
      },
    })
    return {
      before: async (f, denied) => {
        const call = classifyCall(f.tool!, { cli: c.cli, spec })
        return (await gate.before({ call, denied: call.kind === 'edit' && (await denied), answer: {} })).answer
      },
      beforeEnd: gate.wrapEnd(undefined, () => {}),
    }
  },

  // 用户升级成「拦截」的教训在外面也只提醒：外面没有「请用户放行」那一步，拦了就过不去
  lessons: async (c) => {
    const { experience } = await projectKnowledge(c.project, c.agents, c.ownerId)
    const push = knowledgePush({
      task: { id: c.ownerId, parentTaskId: '', messages: [] },
      project: c.project,
      agents: c.agents,
      cwd: c.project.path,
      step: '',
      experience: experience?.list,
      note: () => {},
      changed: () => {},
    })
    return {
      before: async (f) => ({ context: await push.before(f) }),
      after: async (f) => ({ context: await push.after(f) }),
    }
  },
}
