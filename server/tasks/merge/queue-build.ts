/**
 * 编译怎么排队（从 build.ts 抽出来）：面板对话的 request_build 和给面板外的 Agent 用的 project_build
 * （server/external/sources/build.ts）都走这里。按编译目录独占，所以同一个目录里外排的是同一个队，不会撞在一起。
 * 该跑哪几步由调用方先挑好（shared/test-steps.ts 的 buildSteps / buildStepsFor），编完怎么把结果交回去也归调用方
 */
import { externalName, isExternalId } from '../../../shared/external/ids.ts'
import type { Project, TestStep } from '../../../shared/schema.ts'
import type { BgJob } from '../../background.ts'
import { editorOpenNote } from '../../bg/editor-open.ts'
import { stepRun } from '../../step-run.ts'
import type { TasksScope } from '../scope.ts'

/** Agent 用 run_background 交来的编译命令：跑这一条，不跑项目测试步骤 */
export interface CustomBuild {
  name: string
  command: string
  cwd: string
  timeoutMinutes?: number
}

export interface QueueBuildInput {
  /** 后台命令记在谁名下：对话 id，或面板外的会话 id */
  ownerId: string
  project: Pick<Project, 'wslDistro'>
  /** 编译目录，也是排队的键：里外要用同一种写法（项目存的 path 原样），写法不同就成了两个队 */
  root: string
  steps: TestStep[]
  custom?: CustomBuild
  /** 结果由调用方自己等着取，不往对话里推：面板外的会话没有对话可推 */
  quiet?: boolean
}

export interface QueuedBuild {
  /** 后台命令的编号，和 names 一一对应 */
  ids: string[]
  names: string[]
  /** 编辑器开着、链接会失败时的那一句，没有为空 */
  editorNote: string
  /** 排进去之前占着这个目录的，正在跑的在前 */
  before: BgJob[]
}

export async function queueBuild(
  bg: Pick<TasksScope['background'], 'start' | 'occupants'>,
  { ownerId, project, root, steps, custom, quiet }: QueueBuildInput,
): Promise<{ ok: true; build: QueuedBuild } | { ok: false; info: string; /** 已经排进去的几步 */ ids: string[] }> {
  // 先看占着的再排：排进去以后自己的也算在里面
  const before = bg.occupants(root)
  const ids: string[] = []
  const runs = custom
    ? [{ name: custom.name, command: custom.command, cwd: custom.cwd, timeoutMinutes: custom.timeoutMinutes }]
    : await Promise.all(
        steps.map(async (st) => ({
          name: st.name,
          // 按步骤自己的环境直接起进程，不再包一层字符串交给设置里的 shell（server/step-run.ts）
          ...(await stepRun(st, process.platform, project.wslDistro)),
          cwd: st.cwd,
          timeoutMinutes: undefined as number | undefined,
        })),
      )
  // 编辑器开着时编辑器目标会在链接时失败：交出去时就说，不等几分钟后 LNK1104（server/bg/editor-open.ts）
  const editorNote = await editorOpenNote(runs.map((x) => x.command)).catch(() => '')
  for (const x of runs) {
    const r = bg.start({
      taskId: ownerId,
      ...x,
      name: x.name.startsWith('UE 编译') ? x.name : `UE 编译：${x.name}`,
      root,
      exclusive: true,
      // 编译结果只报状态，失败带日志路径（用户 2026-11-15 要求，ADR 0067）
      brief: true,
      ...(quiet && { quiet: true }),
    })
    if (!r.ok) return { ok: false, info: r.info, ids }
    ids.push(r.id!)
  }
  return { ok: true, build: { ids, names: runs.map((x) => x.name), editorNote, before } }
}

/** 占着编译目录的是谁：对话给标题，面板外的给「外面的 Codex（a1b2c3）」；已经读不到的对话跳过 */
export async function holderNames(
  before: Pick<BgJob, 'taskId'>[],
  readTitle: (id: string) => Promise<string | undefined>,
): Promise<string[]> {
  const names: string[] = []
  for (const id of new Set(before.map((j) => j.taskId))) {
    const title = isExternalId(id) ? undefined : await readTitle(id)
    const name = isExternalId(id) ? externalName(id) : title === undefined ? '' : `「${title}」`
    if (name) names.push(name)
  }
  return names
}
