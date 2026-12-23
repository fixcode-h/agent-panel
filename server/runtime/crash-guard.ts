/**
 * 没人接住的异常怎么办（faults.ts 判是哪一类）：
 * - 外面的东西不对（程序起不来、连不上、写不进去）：记日志、推到页面，接着跑；
 * - 程序自己的错误：退出，由托盘或系统服务重新拉起。退出前先收拾——在跑的对话按内存里最新的样子写盘、
 *   停掉 CLI，不然说到一半的话丢了，CLI 还在后台接着改项目。整个过程限时，怎样都会退。
 */
import { log, logFile } from '../log.ts'
import { faultKind, reportFault } from './faults.ts'

/** 收拾最多多久：盘卡住、CLI 停不下来也要能退，托盘等着拉起新的 */
const LIMIT_MS = 3000
/** 其中等 CLI 自己停多久，剩下的留给最后一次写盘 */
const STOP_MS = 2000

export interface ExitSteps {
  /** 在跑的对话写盘 */
  save: () => Promise<unknown>
  /** 停掉在跑的对话和它们的 CLI */
  stop: () => Promise<unknown>
  /** 还没停下的进程直接杀掉 */
  kill: () => void
}

let steps: ExitSteps | undefined // 模块状态：接线，服务启动完登记；登记之前没有对话在跑，出错直接退
let dying = false // 模块状态：会话，已经在退出

/** 登记退出前要做的事 */
export const onFatalExit = (s: ExitSteps) => {
  steps = s
}

/**
 * 依次收拾。先写一次再停：停的过程可能卡住，最要紧的话先落盘；停完再写一次，把「已中断」的状态补上。
 * 哪一步出错都记下来接着做下一步
 */
export async function windDown(s: ExitSteps, stopMs = STOP_MS) {
  const step = async (name: string, run: () => unknown) => {
    try {
      await run()
    } catch (e) {
      log.error('process', `退出前${name}失败`, e)
    }
  }
  await step('保存对话', s.save)
  await step('停止执行中的 CLI', () => Promise.race([s.stop(), new Promise((r) => setTimeout(r, stopMs))]))
  await step('结束剩下的 CLI 进程', s.kill)
  await step('保存对话', s.save)
}

function quit() {
  try {
    process.exit(1)
  } catch {
    // exit 监听里抛错会打断退出；再调一次 Node 就不跑监听、直接退
    process.exit(1)
  }
}

function die(e: unknown) {
  if (dying) return log.error('process', '退出途中又出错，继续退出', e)
  dying = true
  // 先定好最晚什么时候退：后面不管哪一步卡住、抛错都不会挂着
  setTimeout(quit, LIMIT_MS)
  const text = e instanceof Error ? (e.stack ?? e.message) : String(e)
  log.error('process', '未处理的异常，程序退出', e)
  // 托盘弹窗只显示最后几行，堆栈会把开头的原因挤掉：最后再说一遍
  const why = text.split('\n', 1)[0]
  process.stderr.write(`${text}\n\n面板出错退出：${why}\n运行日志：${logFile()}\n`)
  if (steps) void windDown(steps).finally(quit)
  else quit()
}

/** 服务端启动时调用一次 */
export function installCrashGuard() {
  process.on('uncaughtException', (e: unknown) => {
    try {
      const kind = dying ? null : faultKind(e)
      if (kind === 'pipe') log.error('process', '往已经关闭的管道或连接写入失败（已忽略，服务继续运行）', e)
      // 还没启动完（steps 没登记）时哪一类都退：模块加载到一半断了，留着也只是一个没在服务的空进程
      else if (kind && steps) reportFault(kind, e as Error)
      else die(e)
    } catch (err) {
      // 这里面再抛出去 Node 会当场退出，来不及写盘
      die(err)
    }
  })
  // 漏掉的 Promise 拒绝只记下来，不让整个服务因为一处疏漏退出
  process.on('unhandledRejection', (e) => log.error('process', '未处理的 Promise 拒绝', e))
}
