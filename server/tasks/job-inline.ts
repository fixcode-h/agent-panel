/**
 * 在工具里等后台命令的登记（shared/jobs/inline-wait.ts）：工具交出命令后在这里挂个等待，
 * 命令跑完时 jobs.ts 先问这里有没有人在等——有就把推回时要说的那段话交给等的工具、不再推信；
 * 等到上限还没跑完的撤掉登记，之后照常推回对话。
 */
export function createInlineJobs() {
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
