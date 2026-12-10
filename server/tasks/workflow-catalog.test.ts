import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WorkflowInput, type Workflow } from '../../shared/schema.ts'
import { BUILTIN_WORKFLOWS, buildWorkflow } from '../../shared/builtin/workflows.ts'
import { workflowCatalog } from './workflow-catalog.ts'

const copy = (key: string, id: string): Workflow => {
  const w = BUILTIN_WORKFLOWS.find((x) => x.key === key)!
  return {
    ...WorkflowInput.parse({ ...buildWorkflow(w, (k) => `agent-${k}`), categoryId: 'c' }),
    id,
    origin: `builtin:${key}`,
    createdAt: '',
    updatedAt: '',
  } as Workflow
}

test('可用工作流：项目默认 + 勾了的，没勾的不列（「方案设计」ADR 0095 下线后不再每个项目都能起）', () => {
  const general = copy('project-general', 'g')
  const spec = copy('openspec', 'r')
  const all = [general, spec]
  const names = (ids: string[]) => workflowCatalog({ workflowIds: ids }, all, general).map((w) => w.name)
  assert.deepEqual(names([]), ['通用项目'])
  assert.deepEqual(names(['r']), ['通用项目', '功能开发（OpenSpec）'])
})
