/**
 * 测试里手写的假存储（一个 Map、一个对象）用的 `edit`：和真的一样只把返回的字段盖上去，null 不改。
 * 要测合并、并发的用真的 createTaskStore，不用这个。
 */
import type { Task } from '../../shared/schema.ts'
import type { TaskWrites } from './store-write.ts'

export const fakeEdit =
  (get: (id: string) => Task | null | undefined): TaskWrites['edit'] =>
  async (id, change) => {
    const task = get(id)
    const patch = task && (typeof change === 'function' ? change(task) : change)
    return patch ? Object.assign(task, patch) : null
  }
