// 一轮执行交给引擎的「编译 / 测试 / 后台命令」类能力（重构文档第 3、5 条：从 createRun 的 start 里拆出来，按 EngineHost 的小接口分组）。
import type { RealContext } from '../exec/real-context.ts'
import { currentTestSteps, isUeBuildCommand } from '../../shared/test-steps.ts'
import { noPushEnv } from '../exec/no-push.ts'
import { holdEnd } from '../bg/end-hooks.ts'
import { editorOpenNote } from '../bg/editor-open.ts'
import { parentRunRole } from './helpers.ts'

import type { TurnCapsCtx } from './turn-caps-conv.ts'

/** 编译、测试和后台命令的能力：UE 编译占位、测试验收、run_background */
export async function buildCaps(c: TurnCapsCtx) {
  const { sc, entry, task, project, found, dir, ueRole, ueProject } = c
  return {
    ueBuild:
      ueRole === 'child'
        ? { role: 'child', request: (note) => sc.childRequestBuild(entry.task, note) }
        : ueRole === 'parent' && found
          ? { role: 'parent', request: (note, kids) => sc.parentRequestBuild(entry.task, found, note, kids) }
          : undefined,
    // 只有项目里的对话有：工作流的测试验收节点照常按快照里的完整步骤跑
    verify:
      task.mode !== 'workflow' && found?.id
        ? {
            // 按项目当前步骤拼这一轮的提示词（一次取一次，这一轮不再重读）；项目读不到才用任务快照
            steps: currentTestSteps(task.testSteps, found),
            platform: process.platform,
            wslDistro: found.wslDistro,
            scaled: found.scaledVerify,
            ueProject,
            // 这次任务实际改了哪些文件：服务端算好「本轮该跑哪几条 + 命令」再交给模型，不靠它自己筛。
            // getter 现取：runner 在这一轮里会刷新 task.changes，保活的下一条消息要按新的改动清单算
            get changedFiles() {
              return entry.task.changes.map((c) => c.path)
            },
            ...(await parentRunRole(entry.task, found)),
          }
        : undefined,
    // 只给对话用：工作流节点一跑完就结束，结果没有地方推回
    runBackground:
      task.mode !== 'workflow' && dir
        ? async (input) => {
            // UE 的编译归父对话、按编译目录占位（ADR 0004）。以前这里一律拒收、让它改用 request_build，
            // request_build 坏掉时 Agent 只能去前台硬跑（用户 2026-11-12 报）。现在不拒收，面板替它分流：
            // 子对话交来的转成向父对话的申请，父对话交来的排进编译目录的占位队列（ADR 0006 补充 2026-11-12）
            if (ueRole && isUeBuildCommand(input.command)) {
              if (ueRole === 'child') {
                const r = await sc.childRequestBuild(
                  entry.task,
                  `交来的编译命令（子对话不自己编译，面板转成了申请）：${input.command}`,
                )
                return r.ok
                  ? {
                      ok: true,
                      info: `UE 项目里子对话不自己编译，面板已把这条编译命令转成向父对话的编译申请：${r.info}`,
                    }
                  : r
              }
              if (!found) return { ok: false, info: '找不到这个对话所在的项目，没法按编译目录占位编译' }
              return sc.parentRequestBuild(entry.task, found, `run_background 交来的编译：${input.name}`, [], {
                name: input.name,
                command: input.command,
                cwd: input.cwd,
                timeoutMinutes: input.timeoutMinutes,
              })
            }
            const { onEnd, ...job } = input
            const r = sc.background.start({
              ...job,
              // 编译会抢文件锁：没写 exclusive 的 UE 编译也按目录排队
              exclusive: job.exclusive || isUeBuildCommand(job.command),
              // 交来的 service 原样带上（BgJob.service）：常驻服务不催、不算在等结果
              taskId: task.id,
              root: dir,
              env: noPushEnv(entry.task, project?.gitPolicy),
              // 结果里只列这次改到的文件里的警告（BgJob.focus）
              focus: entry.task.changes.map((c) => c.path),
            })
            // 结束回调（自建工具交给后台跑的）：按编号登记，命令置终态时 server/bg/end-hooks.ts 调
            if (onEnd && r.ok && r.id) holdEnd(r.id, onEnd)
            // 编辑器开着时编辑器目标会在链接时失败：交出去时就说（server/bg/editor-open.ts）
            const editorNote = r.ok ? await editorOpenNote([job.command]).catch(() => '') : ''
            return editorNote ? { ...r, info: `${r.info}\n${editorNote}` } : r
          }
        : undefined,
    // 交出去的后台命令先在工具里等一会儿（shared/jobs/inline-wait.ts）
    awaitJobs: async (ids, ms, signal, liveOnly) => {
      // 没点名编号：等这个对话正在跑、在排队的全部（常驻服务不会自己结束，不等）
      const live = () =>
        sc.background
          .list(task.id)
          .filter((j) => !j.service && (j.state === 'queued' || j.state === 'running'))
          .map((j) => j.id)
      const all = !ids.length ? live() : liveOnly ? ids.filter((id) => live().includes(id)) : ids
      return { ...(await sc.inlineJobs.wait(all, ms, { taskId: task.id, signal })), ids: all }
    },
    // wait_results：等这个对话名下登记着的没出结果的项（server/pending/），出一个回一个
    awaitPending: async (ids, o) => {
      const open = await sc.pending.open(task.id)
      const waited = ids.length ? open.filter((x) => ids.includes(x.id)) : open
      const r = await sc.inlineJobs.wait(
        waited.map((x) => x.id),
        o.ms,
        {
          taskId: task.id,
          signal: o.signal,
          cancel: o.cancel,
          hold: o.hold,
          any: true,
        },
      )
      const got = new Set(r.done.map((d) => d.id))
      return { ...r, waited, left: (await sc.pending.open(task.id)).filter((x) => !got.has(x.id)) }
    },
    checkBackground: (id) => sc.background.check(task.id, id),
    stopBackground: (id) => sc.background.stopOne(task.id, id),
  } satisfies Partial<RealContext>
}
