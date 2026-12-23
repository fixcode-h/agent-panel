/**
 * 设置、角色、工作流、分类、标签、项目分类、项目、定时计划的接口契约（写法见 ./define.ts）。
 *
 * 这些接口直接回存盘的那份记录，所以 res 用完整 schema：契约测试（contractProblems）会拦下
 * 「schema 替它补了默认值」的情况，也就是服务端少给了字段。
 */
import { z } from 'zod'
import { Schedule, ScheduleInput } from '../schedule/index.ts'
import {
  Agent,
  AgentInput,
  Category,
  CategoryInput,
  Project,
  ProjectCategory,
  ProjectCategoryInput,
  ProjectInput,
  Tag,
  TagInput,
  Workflow,
  WorkflowInput,
} from '../schema.ts'
import { SettingsPatch } from '../setting-fields/patch.ts'
import { Settings } from '../settings-schema.ts'
import { endpoint } from './define.ts'

/** 删除成功回 204，没有返回体 */
const NoContent = z.void()

/** 项目分类带 builtin 标记返回（以固定 id 为准，见 server/index.ts 的 withBuiltinFlag）：不能靠默认值补 */
const ProjectCategoryRow = ProjectCategory.extend({ builtin: z.boolean() })

export const catalogContract = {
  /** 密钥（API 的密钥、环境变量里的令牌）只给末四位，改的时候没动过的原样交回来就行（shared/setting-fields/secrets.ts） */
  settings: endpoint({ method: 'GET', path: '/settings', res: Settings }),
  /**
   * 改设置：只带改动的字段，服务端合进最新的一份再校验、落盘，返回合好的整份；同时来的几次一个接一个合，都留得下。
   * 对象按键逐层合并，数组和单个值整个替换，值写 null 是去掉这个键（表里去掉一条、固定的字段回到默认值）；
   * 不认得的字段报错。插件的开关和参数不在这里改（`PUT /plugins/:id`）。规则和类型见 shared/setting-fields/patch.ts。
   *
   * 存好后经页面事件流发 `changed: settings`（shared/live/changed.ts），别的标签页重新取一次。
   * `PUT /settings`（整份提交）只留给更新前就开着的旧页面和测试脚本，同样按上面的规则合并，新代码不要用
   */
  patchSettings: endpoint({ method: 'PATCH', path: '/settings', body: SettingsPatch, res: Settings }),

  categories: endpoint({ method: 'GET', path: '/categories', res: z.array(Category) }),
  createCategory: endpoint({ method: 'POST', path: '/categories', body: CategoryInput, res: Category }),
  /** 改名时不带 scope：沿用原来的 */
  renameCategory: endpoint({
    method: 'PUT',
    path: '/categories/:id',
    body: CategoryInput.partial({ scope: true }),
    res: Category,
  }),
  deleteCategory: endpoint({ method: 'DELETE', path: '/categories/:id', res: NoContent }),

  tags: endpoint({ method: 'GET', path: '/tags', res: z.array(Tag) }),
  createTag: endpoint({ method: 'POST', path: '/tags', body: TagInput, res: Tag }),
  updateTag: endpoint({ method: 'PUT', path: '/tags/:id', body: TagInput, res: Tag }),
  deleteTag: endpoint({ method: 'DELETE', path: '/tags/:id', res: NoContent }),

  agents: endpoint({ method: 'GET', path: '/agents', res: z.array(Agent) }),
  createAgent: endpoint({ method: 'POST', path: '/agents', body: AgentInput, res: Agent }),
  updateAgent: endpoint({ method: 'PUT', path: '/agents/:id', body: AgentInput, res: Agent }),
  deleteAgent: endpoint({ method: 'DELETE', path: '/agents/:id', res: NoContent }),

  workflows: endpoint({ method: 'GET', path: '/workflows', res: z.array(Workflow) }),
  createWorkflow: endpoint({ method: 'POST', path: '/workflows', body: WorkflowInput, res: Workflow }),
  updateWorkflow: endpoint({ method: 'PUT', path: '/workflows/:id', body: WorkflowInput, res: Workflow }),
  deleteWorkflow: endpoint({ method: 'DELETE', path: '/workflows/:id', res: NoContent }),

  projectCategories: endpoint({ method: 'GET', path: '/project-categories', res: z.array(ProjectCategoryRow) }),
  createProjectCategory: endpoint({
    method: 'POST',
    path: '/project-categories',
    body: ProjectCategoryInput,
    res: ProjectCategoryRow,
  }),
  updateProjectCategory: endpoint({
    method: 'PUT',
    path: '/project-categories/:id',
    body: ProjectCategoryInput,
    res: ProjectCategoryRow,
  }),
  deleteProjectCategory: endpoint({ method: 'DELETE', path: '/project-categories/:id', res: NoContent }),

  projects: endpoint({ method: 'GET', path: '/projects', res: z.array(Project) }),
  createProject: endpoint({ method: 'POST', path: '/projects', body: ProjectInput, res: Project }),
  /** 侧栏拖拽后的顺序：body 是全部项目的 id */
  orderProjects: endpoint({ method: 'PUT', path: '/projects/order', body: z.array(z.string()), res: z.array(Project) }),
  deleteProject: endpoint({ method: 'DELETE', path: '/projects/:id', res: NoContent }),

  schedules: endpoint({ method: 'GET', path: '/schedules', res: z.array(Schedule) }),
  createSchedule: endpoint({ method: 'POST', path: '/schedules', body: ScheduleInput, res: Schedule }),
  updateSchedule: endpoint({ method: 'PUT', path: '/schedules/:id', body: ScheduleInput, res: Schedule }),
  deleteSchedule: endpoint({ method: 'DELETE', path: '/schedules/:id', res: NoContent }),
  /** 立即执行一次：taskId 是新建的对话，没起来时是空串、原因在 schedule.lastError */
  runSchedule: endpoint({
    method: 'POST',
    path: '/schedules/:id/run',
    body: z.object({}),
    res: z.object({ schedule: Schedule, taskId: z.string() }),
  }),
}
