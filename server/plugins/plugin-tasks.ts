import type { TaskJob } from '../../shared/schema.ts'
import { log } from '../log.ts'
import type { PluginTaskJob, PluginTaskMessage, PluginTasks } from './sdk.ts'

/**
 * 插件自己的对话（插件接口 23，ADR 0096）：task.plugin 以「<插件 id>.」开头的对话归这个插件。
 * 插件能建（不开始执行，例如 UI 设计每个设计一个对话）、往里写说明、替用户发话，
 * 以及把自己不经 AI 的活（出图、切图）登记成这个对话的作业：作业在跑时对话算「等结果」，
 * 运行区列出来、停止按钮停得掉，和后台命令同一个口径（shared/task.ts 的 convState）。
 *
 * 建对话、写说明要用对话模块（server/tasks/plugin-ops.ts），由 server/index.ts 启动时接上：
 * 这里不反过来 import 对话模块，免得 plugins → tasks → plugins 绕成环
 */
export interface PluginTaskWiring {
  create: (input: {
    plugin: string
    title: string
    messages: PluginTaskMessage[]
    askUser: boolean
  }) => Promise<{ id: string }>
  /** 对话还在：没删、没进回收站；返回 task.plugin，不在了返回 undefined */
  pluginOf: (taskId: string) => Promise<string | undefined>
  note: (taskId: string, text: string, error: boolean) => Promise<void>
  /** 进程内调面板接口（和面板动作同一个，server/index.ts 的 callApi） */
  api: (method: string, path: string, body?: unknown) => Promise<unknown>
}
let wiring: PluginTaskWiring | undefined // 模块状态：接线，启动时登记

export function configurePluginTasks(w: PluginTaskWiring) {
  wiring = w
}

interface Running extends PluginTaskJob {
  plugin: string
  startedAt: string
  onStop?: () => void
}
/** 对话 id → 作业 id → 作业。只在内存里：面板重启后插件的活也没了，不用收口 */
const jobs = new Map<string, Map<string, Running>>() // 模块状态：会话，跟着进程一起没

/** 对话上插件在跑的作业：运行区和 convState 的「等结果」都读它（server/tasks/live.ts） */
export function pluginTaskJobs(taskId: string): TaskJob[] {
  return [...(jobs.get(taskId)?.values() ?? [])].map((j) => ({
    id: j.id,
    name: j.label,
    command: '',
    state: 'running' as const,
    startedAt: j.startedAt,
    plugin: j.plugin,
    ...(j.progress ? { progress: j.progress } : {}),
  }))
}

/** 停一条（页面上点终止）：不是插件的作业返回 false，交回后台命令那边处理 */
export function stopPluginJob(taskId: string, id: string): boolean {
  const j = jobs.get(taskId)?.get(id)
  if (!j) return false
  end(taskId, id)
  callStop(j)
  return true
}

/** 对话停止、归档、删除：它名下插件的活一起停（server/tasks/jobs.ts 的 endBackground） */
export function stopPluginJobs(taskId: string) {
  const all = [...(jobs.get(taskId)?.values() ?? [])]
  jobs.delete(taskId)
  all.forEach(callStop)
}

function callStop(j: Running) {
  try {
    j.onStop?.()
  } catch (e) {
    log.warn('plugin', '插件停止作业时出错', { plugin: j.plugin, job: j.id, error: (e as Error).message })
  }
}

function end(taskId: string, id: string) {
  const m = jobs.get(taskId)
  m?.delete(id)
  if (m && !m.size) jobs.delete(taskId)
}

/** 插件只能碰自己的对话：task.plugin 以「<插件 id>.」开头 */
const owns = (pluginId: string, mode: string | undefined) => !!mode && mode.startsWith(`${pluginId}.`)

/** 给插件的 PluginServerContext.tasks */
export function pluginTasksApi(pluginId: string): PluginTasks {
  const need = () => {
    if (!wiring) throw new Error('面板还没准备好，稍后再试')
    return wiring
  }
  const check = async (taskId: string) => {
    const mode = await need().pluginOf(taskId)
    if (!mode) throw new Error(`对话 ${taskId} 不存在`)
    if (!owns(pluginId, mode)) throw new Error(`对话 ${taskId} 不归插件 ${pluginId}`)
  }
  return {
    async create(input) {
      if (!owns(pluginId, input.plugin)) throw new Error(`plugin 要以「${pluginId}.」开头`)
      return need().create({
        plugin: input.plugin,
        title: String(input.title ?? '').slice(0, 200),
        messages: input.messages ?? [],
        askUser: input.askUser ?? true,
      })
    },
    async exists(taskId) {
      return owns(pluginId, await need().pluginOf(taskId))
    },
    async note(taskId, n) {
      await check(taskId)
      await need().note(taskId, String(n.text ?? ''), !!n.error)
    },
    async send(taskId, text) {
      await check(taskId)
      try {
        await need().api('POST', `/tasks/${encodeURIComponent(taskId)}/messages`, { text, attachments: [] })
        return { ok: true, info: '' }
      } catch (e) {
        return { ok: false, info: (e as Error).message }
      }
    },
    busy(taskId, job, onStop) {
      if (!job) {
        // job 为 null：清掉这个插件在这个对话上的全部作业
        for (const j of [...(jobs.get(taskId)?.values() ?? [])]) if (j.plugin === pluginId) end(taskId, j.id)
        return
      }
      const id = `plugin:${pluginId}:${job.id}`
      const m = jobs.get(taskId) ?? jobs.set(taskId, new Map()).get(taskId)!
      const old = m.get(id)
      m.set(id, {
        ...job,
        id,
        plugin: pluginId,
        startedAt: old?.startedAt ?? new Date().toISOString(),
        onStop: onStop ?? old?.onStop,
      })
    },
    done(taskId, jobId) {
      end(taskId, `plugin:${pluginId}:${jobId}`)
    },
  }
}

/** 测试用：清空内存里的作业 */
export function resetPluginTaskJobs() {
  jobs.clear()
}
