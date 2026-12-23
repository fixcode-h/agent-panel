/**
 * 每个对话的改动记录排队做：结束一轮还在拍快照、收留底时下一轮就开始了，起点要等上一轮的终点。
 * git 快照（./changes.ts）和留底（./keep/）共用一条队；lane 是另开的一条（收完一轮之后的慢活，不挡下一轮留底）
 */
const queues = new Map<string, Promise<unknown>>() // 模块状态：排队，丢了没事

export function queued<T>(taskId: string, run: () => Promise<T>, lane = ''): Promise<T> {
  const id = `${taskId}\n${lane}`
  const prev = queues.get(id) ?? Promise.resolve()
  const next = prev.then(run, run)
  const tail = next.catch(() => undefined)
  queues.set(id, tail)
  void tail.then(() => {
    if (queues.get(id) === tail) queues.delete(id)
  })
  return next
}

/** 等一条队里排着的都做完 */
export const settled = (taskId: string, lane = ''): Promise<unknown> =>
  queues.get(`${taskId}\n${lane}`) ?? Promise.resolve()
