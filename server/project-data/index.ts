import { existsSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import type { Project } from '../../shared/schema.ts'
import { realOf, realUnder } from '../disk/real-path.ts'
import { p4Runner } from '../p4-split.ts'
import { log } from '../log.ts'
import { DATA_DIR, writeTextAtomic } from '../store.ts'
import { detectVcs } from '../vcs/detect.ts'
import { p4Open, p4WritePlan } from '../vcs/p4-plan.ts'

/**
 * 插件（和面板自己的功能）按项目存数据的统一入口（「可统一能力盘点」第 7 项，开放给插件）：
 * - shared：团队共享的，放 `文档根/AgentPanel/<名字>/`（UE 用户 2026-11-21 定的位置，表格 2026-11-23 跟上），跟文档一起提交；
 * - local：只在这台机器上用的，放 `<数据目录>/project-data/<名字>/<项目 id>/`；
 * - write：原子写入（先写临时文件再改名）；文件在 P4 工作区里时先 p4 edit（已经在别的 changelist 里的不动），
 *   新文件写完 p4 add——和 Agent 改文件的 p4-auto-open 钩子、UE 保存资源同一份签出规则（server/vcs/p4-plan.ts）。
 *   文档根在 P4 外（项目外层的本地目录）时 p4 说「不在 client 里」，什么都不做。
 *   没记进 P4 时文件照写，原因返回给调用方（也记日志）：不说的话保存看着成功了，提交时才发现漏了
 * 以前 UE、表格各定各的位置、各写一份原子写入，插件写文件时也不知道 P4 的规则。
 */

export interface ProjectDataDeps {
  getProject: (id: string) => Promise<Project | null | undefined>
  docRoot: (p: Project) => Promise<string | undefined>
}

let deps: ProjectDataDeps | undefined // 模块状态：启动时接线一次

export function initProjectData(d: ProjectDataDeps) {
  deps = d
}

/** 按 id 取项目（自建工具这类按项目存数据、又要项目目录的功能用，不另接一份线） */
export async function projectOf(projectId: string): Promise<Project | undefined> {
  if (!deps) throw new Error('项目数据入口还没初始化')
  return (await deps.getProject(projectId)) ?? undefined
}

/** 名字只许字母数字和 - _ .：插件 id 或功能名，拼进路径不能跳出目录 */
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export interface ProjectData {
  /** 团队共享目录：文档根/AgentPanel/<名字>；项目没有文档根时退回 <项目>/docs/AgentPanel/<名字> */
  shared: string
  /** 本机目录：<数据目录>/project-data/<名字>/<项目 id> */
  local: string
  /** 原子写一个文件（文本或 JSON），P4 工作区里先签出、新文件写完 add；返回没记进 P4 的原因（没有就是成功） */
  write: (file: string, data: string | object) => Promise<string | undefined>
}

export async function projectData(projectId: string, name: string): Promise<ProjectData> {
  if (!SAFE.test(name)) throw new Error(`数据目录名不合法：${name}`)
  if (!deps) throw new Error('项目数据入口还没初始化')
  const p = await deps.getProject(projectId)
  if (!p) throw new Error(`没有这个项目：${projectId}`)
  const root = (await deps.docRoot(p).catch(() => undefined)) || path.join(p.path, 'docs')
  return {
    shared: path.join(root, 'AgentPanel', name),
    local: path.join(DATA_DIR, 'project-data', name, encodeURIComponent(projectId)),
    write: (file, data) => writeTracked(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'),
  }
}

/**
 * 写一个文件；在 P4 工作区里按签出规则 edit / add，标着删除又写出来的改记成改动（server/vcs/p4-plan.ts）。
 * P4 出错不挡写入（文件可写时照写），只是没进 changelist：返回原因，调用方带给用户。
 * write 是真正落盘的那一步，拿到的是换掉了软链接的位置：要按项目的编码换行写、要留可执行位的自己写，别的用 writeTracked
 */
export async function trackWrite(file: string, write: (abs: string) => Promise<void>): Promise<string | undefined> {
  const want = path.resolve(file)
  const vcs = await detectVcs(path.dirname(want)).catch(() => undefined)
  if (vcs?.vcs !== 'p4') {
    await write(await realOf(want))
    return undefined
  }
  const abs = await realUnder(vcs.root, want)
  const run = p4Runner(path.dirname(abs), { auto: vcs.root })
  // 新文件不用先问 P4：写完直接 add，库里已经有的、标着删除的由 p4Open 认出来
  const plan = existsSync(abs) ? await p4WritePlan(run, [abs]) : undefined
  const why = plan ? (plan.error ?? (await p4Open(run, 'edit', plan.edit))) : undefined
  try {
    await write(abs)
  } catch (e) {
    if (!why) throw e
    // 没签出来的文件是只读的，写不进去多半就是因为这个：两边的原因一起说
    const err = e as NodeJS.ErrnoException
    throw Object.assign(new Error(`${err.message}（P4 没签出来：${why}）`, { cause: e }), { code: err.code })
  }
  const failed = why ?? (await p4Open(run, 'add', plan ? plan.add : [abs]))
  if (failed) log.warn('vcs', '存好了，但没记进 P4', { file: abs, why: failed })
  return failed
}

/** 同上，原子写入。路径里有软链接的写到它指的文件上：原子写入靠改名，会把链接换成普通文件 */
export const writeTracked = (file: string, text: string) => trackWrite(file, (abs) => writeTextAtomic(abs, text))

/** 存好了、只是没记进 P4 时给用户看的一句；没有就是空串 */
export const untrackedText = (why: string | undefined) =>
  why ? t('文件已经写好，但没记进 P4，提交前自己在 P4V 里补上：{why}', { why }) : ''

/** 同上，删掉了、只是没记进 P4 */
export const undroppedText = (why: string | undefined) =>
  why ? t('已删除，但没记进 P4，提交前自己在 P4V 里补上：{why}', { why }) : ''
