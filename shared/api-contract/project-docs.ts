/**
 * 说明文件（AGENTS.md 这类）和全局部署的接口契约（写法见 ./define.ts；服务端 /project-docs/*、/doc-jobs/*、/deploy/*）：
 * 读写项目的说明文件、各分支共用的文档根、AI 优化（马上返回作业再查进度），以及全局说明和自带 Skill 的部署。
 */
import { z } from 'zod'
import { DeployConfig, DeployRun, GlobalDocOptimize } from '../deploy.ts'
import type { DeployResult, DeployState, SkillUpdates } from '../deploy.ts'
import type { DocGroupView } from '../doc-root.ts'
import { DocOptimizeInput, type DocJob, type ProjectDoc, type ProjectDocs } from '../docs.ts'
import { endpoint, shaped } from './define.ts'

const DocShape = z.looseObject({ path: z.string(), exists: z.boolean(), content: z.string() })
const Job = shaped<DocJob>(
  z.looseObject({ id: z.string(), path: z.string(), status: z.enum(['running', 'done', 'failed']), text: z.string() }),
)
const GroupShape = z.looseObject({})
const StateShape = z.looseObject({
  config: z.looseObject({}),
  template: z.string(),
  skills: z.array(z.looseObject({})),
})
const State = shaped<DeployState>(StateShape)

export const projectDocsContract = {
  list: endpoint({
    method: 'GET',
    path: '/project-docs/:projectId',
    res: shaped<ProjectDocs>(z.looseObject({ dir: z.string(), files: z.array(DocShape) })),
  }),
  save: endpoint({
    method: 'PUT',
    path: '/project-docs/:projectId',
    body: z.object({ path: z.string(), content: z.string() }),
    res: shaped<ProjectDoc>(DocShape),
  }),
  /** P4 / SVN 各分支共用的文档根（文档放在项目外时才有，别的项目是 null） */
  docGroup: endpoint({
    method: 'GET',
    path: '/project-docs/:projectId/doc-group',
    res: shaped<DocGroupView | null>(GroupShape.nullish()),
  }),
  setDocGroupRoot: endpoint({
    method: 'PUT',
    path: '/project-docs/:projectId/doc-group',
    body: z.object({ root: z.string() }),
    res: shaped<DocGroupView>(GroupShape),
  }),
  optimize: endpoint({ method: 'POST', path: '/project-docs/:projectId/optimize', body: DocOptimizeInput, res: Job }),
  job: endpoint({ method: 'GET', path: '/doc-jobs/:id', res: Job }),
  stopJob: endpoint({ method: 'POST', path: '/doc-jobs/:id/stop', body: z.object({}), res: Job }),
}

export const deployContract = {
  state: endpoint({ method: 'GET', path: '/deploy', res: State }),
  /** 自带 Skill 有没有新版本 */
  updates: endpoint({ method: 'GET', path: '/deploy/updates', res: shaped<SkillUpdates>(z.looseObject({})) }),
  save: endpoint({ method: 'PUT', path: '/deploy', body: DeployConfig, res: State }),
  run: endpoint({
    method: 'POST',
    path: '/deploy/run',
    body: DeployRun,
    res: shaped<{ result: DeployResult; state: DeployState }>(
      z.looseObject({ result: z.looseObject({}), state: StateShape }),
    ),
  }),
  optimize: endpoint({ method: 'POST', path: '/deploy/optimize', body: GlobalDocOptimize, res: Job }),
}
