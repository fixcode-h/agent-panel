/**
 * 在工具里等后台命令的登记（shared/jobs/inline-wait.ts）：工具交出命令后在这里挂个等待，
 * 命令跑完时 jobs.ts 先问这里有没有人在等——有就把推回时要说的那段话交给等的工具、不再推信；
 * 等到上限还没跑完的撤掉登记，之后照常推回对话。
 */
/**
 * 端到端测试把它设成 0（scripts/e2e/harness.mjs）：那些用例要的是「交出去马上返回、结果推回」这条路
 * （等后台命令时切走、宽限不回收……），在工具里等会让它们等不到「停在等结果」的状态
 */
const LIMIT_MS = process.env.AGENT_PANEL_INLINE_JOB_WAIT_MS

export function createInlineJobs(limitMs = LIMIT_MS === undefined ? Infinity : Number(LIMIT_MS)) {
  const waiters = new Map<string, (text: string) => void>()
  return {
    /** 命令跑完：有工具在等就交给它，返回 true（调用方就不再推回对话） */
    claim(id: string, text: string) {
      const w = waiters.get(id)
      if (!w) return false
      waiters.delete(id)
      w(text)
      return true
    },
    /** 等这几条最多 ms 毫秒，返回期间跑完的（编号 + 结果说明）；没跑完的撤掉登记，留给推回 */
    wait(ids: string[], ms: number): Promise<{ id: string; text: string }[]> {
      const done: { id: string; text: string }[] = []
      ms = Math.min(ms, limitMs)
      if (!(ms > 0)) return Promise.resolve(done)
      const want = ids.filter((id) => !waiters.has(id))
      if (!want.length) return Promise.resolve(done)
      return new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          for (const id of want) waiters.delete(id)
          resolve(done)
        }
        const timer = setTimeout(finish, ms)
        for (const id of want)
          waiters.set(id, (text) => {
            done.push({ id, text })
            if (done.length === want.length) finish()
          })
      })
    },
  }
}
