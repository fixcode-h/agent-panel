/**
 * 没人接住的错误里，哪些不值得让整个面板退出，以及怎么告诉用户。
 *
 * 面板一个进程里同时跑着很多对话：某处漏接一个 error 事件（程序没装、端口没开、磁盘满了写不进日志），
 * 只坏那一处；退出则所有对话都断。所以这几类只记日志并推到页面上，其余（TypeError、断言、用错句柄）
 * 说明程序自己的状态已经不可信，照旧退出（见 crash-guard.ts）。
 *
 * 这是兜底，不是让人不接错误：流和子进程照样要就地接 error，就地才说得清是哪件事失败了。
 */
import path from 'node:path'
import { type FaultKind, type PanelFault } from '../../shared/live/panel-fault.ts'
import { log } from '../log.ts'
import { addPageFeed, signalPages } from '../page-events.ts'

type Errno = NodeJS.ErrnoException & { address?: string; port?: number; hostname?: string }

/** 网络上的对方不在、断开、地址解析不了；undici（fetch）的几个是连上以后断的 */
// 模块状态：常量，不会改
const NET = new Set(
  (
    'ECONNREFUSED ECONNRESET ECONNABORTED ETIMEDOUT EHOSTUNREACH EHOSTDOWN ENETUNREACH ENETDOWN ENETRESET ' +
    'ENOTFOUND EAI_AGAIN EAI_FAIL EADDRNOTAVAIL UND_ERR_SOCKET UND_ERR_CONNECT_TIMEOUT UND_ERR_HEADERS_TIMEOUT UND_ERR_BODY_TIMEOUT'
  ).split(' '),
)
/** 磁盘、权限、占用、文件不在了：外面的情况。EBADF、EINVAL 是拿错了句柄或参数，属于程序错误，不在里面 */
// 模块状态：常量，不会改
const DISK = new Set(
  (
    'ENOSPC EDQUOT EBUSY EPERM EACCES EROFS EMFILE ENFILE EIO EAGAIN ETXTBSY ' +
    'ENOENT ENOTDIR EISDIR EEXIST ENOTEMPTY ENAMETOOLONG UNKNOWN'
  ).split(' '),
)
/** 不是某个文件的问题，是整块盘、整个进程的 */
// 模块状态：常量，不会改
const WHOLE_DISK = new Set('ENOSPC EDQUOT EROFS EMFILE ENFILE EIO'.split(' '))
// 模块状态：常量，不会改
const FILE_CALLS = new Set(
  (
    'open write writev read close fsync fdatasync ftruncate truncate mkdir mkdtemp rmdir rm rename unlink copyfile cp ' +
    'stat lstat fstat access scandir opendir readlink symlink link chmod utime futime watch'
  ).split(' '),
)

/**
 * 没接住的错误属于哪一类；null 是不认识的，要退出。pipe 是往已经关掉的管道或连接里写：对方已经没了，
 * 这次写本来就没意义（Windows 上报 write EOF，其他系统是 EPIPE），记日志就够，不用打扰人。
 * 只认系统调用报的错：代码自己抛的没有 syscall 和这些 code，一律当程序错误
 */
export function faultKind(e: unknown): FaultKind | 'pipe' | null {
  if (!(e instanceof Error)) return null
  // localhost 同时有 IPv4 和 IPv6 两个地址，都连不上时 Node 把几个错误包在一起，自己不带 syscall
  if (e instanceof AggregateError) {
    const kinds = e.errors.map(faultKind)
    return kinds.length && !kinds.includes(null) ? kinds[0] : null
  }
  const { code = '', syscall = '', cause } = e as Errno
  if (code === 'EPIPE' || (syscall === 'write' && (code === 'EOF' || code === 'ECONNRESET'))) return 'pipe'
  if (syscall.startsWith('spawn')) return 'program'
  // 要停的进程已经没了，或者是更高权限起的
  if (syscall === 'kill' && ['ESRCH', 'EPERM', 'EACCES'].includes(code)) return 'program'
  if (syscall === 'connect' || syscall.startsWith('getaddrinfo') || NET.has(code)) return 'connect'
  if ((syscall === 'listen' || syscall === 'bind') && (code === 'EADDRINUSE' || code === 'EACCES')) return 'connect'
  if (FILE_CALLS.has(syscall) && DISK.has(code)) return 'file'
  // fetch 把真正的原因放在 cause 里，外面是一个光秃秃的 TypeError: fetch failed / terminated
  return !code && cause && faultKind(cause) === 'connect' ? 'connect' : null
}

/** 真正说明原因的那一个：包起来的错误自己没有可看的内容 */
const rootOf = (e: Error): Errno =>
  e instanceof AggregateError && e.errors[0] instanceof Error
    ? rootOf(e.errors[0])
    : !(e as Errno).code && e.cause instanceof Error
      ? rootOf(e.cause)
      : (e as Errno)

/** 说给人看的「哪个程序、哪个地址、哪份文件」，和合并用的身份 */
function describe(kind: FaultKind, e: Error, what: string): Pick<PanelFault, 'key' | 'what' | 'message'> {
  const x = rootOf(e)
  const code = x.code ?? x.name
  const target = kind === 'connect' ? [x.address ?? x.hostname, x.port].filter(Boolean).join(':') : (x.path ?? '')
  // 文件不按单个路径合并：每跑一次工具就是一份新日志，会弹出几十条一样的。盘满这类整台机器的事只算一件，其余按目录算
  const same = kind !== 'file' ? target : WHOLE_DISK.has(code) ? '' : path.dirname(target)
  return {
    key: [kind, code, same].join(' '),
    what: what || target,
    message: x.message || code,
  }
}

/** 同一种错误多久之内合并成一条 */
const MERGE_MS = 10 * 60_000

/**
 * 记日志并推到页面。同一种错误第一次马上报；之后 mergeMs 之内的只数个数，到点有新的再报一次总数。
 * push 返回推给了几个页面：一个都没开时先攒着，等页面连上再补（错误往往出在没人看着的时候）
 */
export function createFaultReporter(push: (f: PanelFault) => number, mergeMs = MERGE_MS) {
  const seen = new Map<string, { fault: PanelFault; told: number }>()
  const waiting = new Map<string, PanelFault>()
  const show = (f: PanelFault) => {
    if (!push(f)) waiting.set(f.key, f)
  }
  const later = (key: string) =>
    setTimeout(() => {
      const s = seen.get(key)!
      const more = s.fault.count - s.told
      // 消停了：下次再出现按新的报
      if (!more) return void seen.delete(key)
      log.error('process', `同样的错误又出现了 ${more} 次：${s.fault.message}`, { what: s.fault.what })
      s.told = s.fault.count
      show({ ...s.fault })
      later(key)
    }, mergeMs).unref()

  return {
    /** what：出错的是哪件事，就地接住的地方说得清；兜底接到的不传，从错误里取 */
    report(kind: FaultKind, e: Error, what = '') {
      const d = describe(kind, e, what)
      const old = seen.get(d.key)
      if (old) {
        old.fault = { ...d, kind, count: old.fault.count + 1 }
        return
      }
      const fault = { ...d, kind, count: 1 }
      seen.set(d.key, { fault, told: 1 })
      // 「没接住的」是漏了一处 error 处理：日志里看到就去那里补上
      const how = what ? '出错了' : '没接住的错误'
      log.error('process', `${how}，不影响别的功能，面板继续运行`, { what: d.what, error: e })
      show(fault)
      later(d.key)
    },
    /** 没有页面时攒下的，取走就清空 */
    takeWaiting() {
      const list = [...waiting.values()]
      waiting.clear()
      return list
    },
  }
}

const signalOf = (fault: PanelFault) => ({ type: 'panel-fault' as const, fault })
// 模块状态：会话，跟着进程一起没；页面那头按 key 换掉旧的提示
const reporter = createFaultReporter((f) => signalPages(signalOf(f)))
export const reportFault = reporter.report

addPageFeed(async (send) => {
  for (const f of reporter.takeWaiting()) await send('panel-fault', signalOf(f))
  return () => {}
})
