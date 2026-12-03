import { randomUUID } from 'node:crypto'
import type { TaskMessage } from '../../shared/schema.ts'
import { makeAlert } from '../../shared/alerts.ts'
import { newTask, taskDeleted } from '../../shared/task.ts'
import { t } from '../../shared/i18n.ts'
import { pluginModeRole } from '../plugins/task-modes.ts'
import type { PluginTaskMessage } from '../plugins/sdk.ts'
import type { TasksScope } from './scope.ts'
import { currentTask } from './read.ts'

/**
 * 插件自己的对话要用到的对话操作（插件接口 23，ADR 0096）：建一个不开始执行的对话、往里写说明、查归属。
 * server/index.ts 启动时交给 server/plugins/plugin-tasks.ts，插件经 PluginServerContext.tasks 调
 */
export function pluginTaskOps(sc: TasksScope) {
  return {
    /** 建对话、不开始执行：插件的对话不属于项目（和 Blender 模型设计一样在 Chat 模式下），角色按清单 taskModes 填 */
    async create(input: { plugin: string; title: string; messages: PluginTaskMessage[]; askUser: boolean }) {
      const role = pluginModeRole(input.plugin, await sc.deps.agents.list())
      if (role && 'error' in role) throw new Error(role.error)
      const now = new Date().toISOString()
      const base = newTask(
        {
          projectId: '',
          mode: 'chat',
          workflowId: '',
          agentId: role?.agentId ?? '',
          cli: '',
          model: '',
          effort: '',
          prompt: input.title || t('新对话'),
          attachments: [],
          params: {},
          askUser: input.askUser,
          plugin: input.plugin,
        },
        undefined,
        now,
        randomUUID(),
      )
      const messages: TaskMessage[] = input.messages.map((m) => ({
        id: randomUUID(),
        role: m.role,
        agentId: '',
        step: '',
        text: String(m.text ?? ''),
        tools: [],
        at: m.at || now,
        ...(m.error ? { error: true, alert: makeAlert('error', '', 'plugin') } : {}),
      }))
      const task = await sc.store.create({
        ...base,
        title: input.title || base.title,
        autoTitle: !input.title,
        messages,
        // 还没开始执行：和一轮做完的对话一样停着，用户发第一句才跑
        status: 'done',
        runStartedAt: '',
      })
      return { id: task.id }
    },
    async pluginOf(taskId: string) {
      const tk = await currentTask(sc, taskId)
      return tk && !taskDeleted(tk) ? tk.plugin : undefined
    },
    /** 写一行说明：在跑的写进内存里那份（随这一轮落盘），没在跑的直接落盘 */
    async note(taskId: string, text: string, error: boolean) {
      const entry = sc.live.get(taskId)
      const tk = entry?.task ?? (await sc.store.get(taskId))
      if (!tk) return
      const at = new Date().toISOString()
      tk.messages.push({
        id: randomUUID(),
        role: 'system',
        agentId: '',
        step: '',
        text,
        tools: [],
        ...(error ? { error: true, alert: makeAlert('error', '', 'plugin') } : {}),
        at,
      })
      tk.updatedAt = at
      if (entry) entry.rev++
      else await sc.store.update(tk.id, tk)
    },
  }
}
