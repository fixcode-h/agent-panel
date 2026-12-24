/**
 * 给面板外的 Agent 用的 project_build（ADR 0114）：不开 VS 就能编译项目。跑的是项目设置里配好的编译步骤，
 * 和面板对话的 request_build 排同一个队（server/tasks/merge/queue-build.ts），不会抢同一个编译目录。
 * 面板对话那边交出去就返回、结果推回对话；外面没有对话可推，所以这里一直等到编完。
 * 等得久了由对外入口回编号，用户取消时它中止 signal，这里去停那几条后台命令
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fmtDuration } from '../../../shared/duration.ts'
import { isExternalId } from '../../../shared/external/ids.ts'
import type { Project, TestStep } from '../../../shared/schema.ts'
import { buildSkipText, buildSteps, buildStepsFor, stepCommand } from '../../../shared/test-steps.ts'
import { jobBody, jobMs, type BgJob } from '../../background.ts'
import { jobChangesText } from '../../bg/changes.ts'
import { holdEnd } from '../../bg/end-hooks.ts'
import { gitRun } from '../../exec/git.ts'
import { mcpText } from '../../plugins/mcp-endpoint/rpc.ts'
import type { McpCallContext, McpResult } from '../../plugins/sdk.ts'
import { onForgetTask } from '../../runtime/task-state.ts'
import { holderNames, queueBuild, type QueuedBuild } from '../../tasks/merge/queue-build.ts'
import { externalDeps, type Background } from '../deps.ts'

// 会话过期时它起过的编译记录也不用留了；面板的对话由回收站那边清（server/tasks/trash.ts）
onForgetTask('external.外面起的编译', (id) => {
  if (isExternalId(id)) externalDeps().background?.forget(id)
})

export interface BuildCall {
  project: Project
  /** Agent 现在所在的目录 */
  cwd: string
  /** 这次改的文件，Agent 写的原文；没写是空的 */
  files: string[]
  ctx: McpCallContext
}

export const BUILD_SCHEMA = {
  type: 'object',
  properties: {
    files: {
      type: 'array',
      items: { type: 'string' },
      description: '这次改的文件，只编它们用得着的步骤；不写就把编译步骤全跑一遍',
    },
  },
}

const NO_STEPS =
  '没有编译：面板里这个项目的「项目设置 → 测试步骤」没有编译步骤（勾「合并时编译」或名字带「编译」的）。请用户补上再调一次。'

/** 「接口没对上」的报错怎么查：外面没有面板的 find */
const HOW =
  '怎么查：接了 UEToVS 就用它按符号查（连引擎一起），没有就用 rg 在项目和引擎的头文件里搜。查不到就停下来告诉用户缺什么。'

/** 没认出错误行时（命令找不到、脚本自己报错）带上最后几行输出，不然只剩一个日志路径 */
const TAIL_LINES = 10

/**
 * 换成相对项目根的写法，编译步骤的适用范围按它比。外面的 Agent 有的写绝对路径，有的相对它自己的目录；
 * 两头都没有的多半是这次删掉的，两种都算上：宁可多编一次，不能把该编的说成不用编
 */
function fromRoot(files: string[], root: string, cwd: string): string[] {
  return files.flatMap((f) => {
    const both = [path.resolve(root, f), path.resolve(cwd, f)]
    const real = both.filter((p) => existsSync(p))
    const rels = (real.length ? real : both)
      .map((p) => path.relative(root, p))
      .filter((r) => r && !r.startsWith('..') && !path.isAbsolute(r))
    // depot 路径、项目外面的照原样比
    return rels.length ? [...new Set(rels)].map((r) => r.replaceAll('\\', '/')) : [f]
  })
}

/**
 * 会话在项目里的另一个 git worktree 里（Claude Code 的 --worktree 默认建在项目的 .claude/worktrees 下）：
 * 按目录认出来的还是外层这个项目，编它就不含那边的改动，报「编译通过」是假的。返回那个 worktree 的根，不是就空串
 */
async function otherWorktree(root: string, cwd: string): Promise<string> {
  const rel = path.relative(root, cwd)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return ''
  const at = async (dir: string) => {
    const r = await gitRun(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], {
      timeoutMs: 5000,
    })
    return r.code === 0 ? r.stdout.trim().split(/\r?\n/) : []
  }
  // Windows 上两头的大小写可能不一样，不能因此当成两个目录
  const eq = (a = '', b = '') => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
  const [[top, repo], [here, same]] = await Promise.all([at(root), at(cwd)])
  // 子仓库的顶层目录也不一样，但它不是同一个仓库
  return here && eq(repo, same) && !eq(top, here) ? here : ''
}

const commandsOf = (steps: TestStep[], project: Project) =>
  steps
    .map(
      (s) =>
        `- ${s.name}：${stepCommand(s, process.platform, project.wslDistro)}${s.cwd ? `（目录 ${s.cwd}，相对项目根）` : ''}`,
    )
    .join('\n')

/** 等一条后台命令结束。登记回调之前就结束了的不会再回调，先看一眼 */
const ended = (j: BgJob) => new Promise<void>((done) => (j.endedAt ? done() : holdEnd(j.id, () => done())))

/** 编译的进度：还排着的说清前面是谁，轮到了换成正在编 */
function follow(owner: string, b: QueuedBuild, progress: (text: string) => void) {
  const say = (s: string) => progress([s, b.editorNote].filter(Boolean).join('。'))
  const running = () => say(`正在编译${b.names.map((n) => `「${n}」`).join('、')}`)
  const ahead = b.before.filter((j) => !j.endedAt)
  if (!ahead.length) return running()
  // 名字要读对话，等它的时候可能已经轮到了
  let begun = false
  void Promise.all(ahead.map(ended)).then(() => {
    begun = true
    running()
  })
  const others = ahead.filter((j) => j.taskId !== owner)
  void holderNames(others, async (id) => externalDeps().taskTitle?.(id)).then(
    (names) => begun || say(`在排队，前面${names.length ? `${names.join('、')}的` : '还有'}编译没跑完`),
    () => begun || say('在排队，前面还有编译没跑完'),
  )
}

function lineOf(name: string, j: BgJob): string {
  const took = fmtDuration(jobMs(j))
  if (j.state === 'done') return `编译通过：「${name}」，用时 ${took}。`
  if (j.state === 'stopped') return `编译停了，没有编完：「${name}」（跑了 ${took}）。`
  return `编译没通过：「${name}」（退出码 ${j.code ?? '无'}，用时 ${took}）。`
}

/** 一步的结果，内容和面板对话收到的同一份：成功只有状态，失败带错误行、日志路径和提醒 */
function textOf(name: string, j: BgJob): string {
  const last = j.lines.at(-1) ?? ''
  if (j.state === 'stopped')
    // 面板补的说明都用（开头，例如进程没在限期内退出、可能还在跑
    return [lineOf(name, j), last.startsWith('（') ? last : ''].filter(Boolean).join('\n')
  const tail = j.state === 'failed' && !j.digest?.errors.length ? j.lines.slice(-TAIL_LINES).join('\n') : ''
  return [
    lineOf(name, j),
    j.changed ? '注意：编的时候工作目录里的文件被改过，结果可能已经不准，必要时重编一次。' : '',
    jobChangesText(j.changes),
    jobBody(j, HOW),
    tail && `最后的输出：\n\`\`\`\n${tail}\n\`\`\``,
  ]
    .filter(Boolean)
    .join('\n')
}

/** 等编完；signal 中止就停掉这几条，等它们真的停了才返回 */
async function finish(bg: Background, b: QueuedBuild, ctx: McpCallContext): Promise<McpResult> {
  const mine = bg.list(ctx.taskId)
  const jobs = b.ids.map((id) => mine.find((j) => j.id === id)!)
  const stop = () => {
    for (const j of jobs) if (!j.endedAt) bg.stopOne(ctx.taskId, j.id)
  }
  if (ctx.signal?.aborted) stop()
  else ctx.signal?.addEventListener('abort', stop, { once: true })
  follow(ctx.taskId, b, (s) => ctx.progress?.(s))
  await Promise.all(jobs.map(ended))
  ctx.signal?.removeEventListener('abort', stop)
  const text = jobs.map((j, i) => textOf(b.names[i], j)).join('\n\n')
  return mcpText(
    text,
    jobs.some((j) => j.state !== 'done'),
  )
}

export async function projectBuild({ project, cwd, files, ctx }: BuildCall): Promise<McpResult> {
  const bg = externalDeps().background
  if (!bg) return mcpText('没有编译：面板还没准备好，过一会儿再调一次。', true)
  const all = buildSteps(project.testSteps)
  if (!all.length) return mcpText(NO_STEPS, true)
  // 没写改了哪些文件时不知道要不要编，全编；和 request_build 同一个口径
  const steps = files.length ? buildStepsFor(project.testSteps, fromRoot(files, project.path, cwd)) : all
  if (!steps.length) return mcpText(`没有编译：${buildSkipText(project.testSteps, files)}`)
  const other = await otherWorktree(project.path, cwd).catch(() => '')
  if (other)
    return mcpText(
      `没有编译：这个工具编的是项目目录 ${project.path}，你现在在另一个 worktree（${other}）里，编了也不含你的改动。合回项目目录以后再调，或者自己在这边跑：\n${commandsOf(steps, project)}`,
      true,
    )
  const r = await queueBuild(bg, { ownerId: ctx.taskId, project, root: project.path, steps, quiet: true })
  if (r.ok) return finish(bg, r.build, ctx)
  // 后面一步的写法不对：前面排进去的也不编了，不然没人等它的结果
  for (const id of r.ids) bg.stopOne(ctx.taskId, id)
  return mcpText(`没有编译：${r.info}`, true)
}
