/**
 * p4 / svn 的唯一运行入口（版本管理服务，ADR 0073）：面板里的 p4Runner、vcsRun 和插件经开放模块跑的 p4 都走这里。
 * 以前有四套写法（runProcess、execFile、UE 插件自己的 execFile、表格插件），UE 那套不设 PWD——p4 在 Unix 上按 PWD 找
 * .p4config，不设就连到面板启动目录的 client 上；也没法统一限流和计数，P4 服务器慢时一页打开能同时起几十个 p4。
 * git 不在这里：走 server/exec/git.ts（它有自己的锁和快照逻辑）
 */
import { spawn } from 'node:child_process'
import { childEnv } from '../exec/process.ts'
import { createGate } from '../slots.ts'
import { createStall } from './stall.ts'

export type VcsCmd = 'p4' | 'svn'

/** 输出最大读这么多（旧版本的文件内容，和表格打开文件的上限一致） */
export const VCS_MAX_BYTES = 64 * 1024 * 1024
/** 同一种命令同时最多跑这么多个：P4 服务器慢的时候不至于一下压上几十个连接 */
const PARALLEL = 8
/** 环境变量是测试用的：服务器不回话的用例不用真等一分钟 */
const DEFAULT_TIMEOUT_MS = Number(process.env.AGENT_PANEL_VCS_TIMEOUT_MS) || 60_000
/**
 * 用户设了外部比较工具（P4DIFF、DIFF，或 p4 set 存在本机的）时，带 -du / -ds 的 p4 diff 也会去打开它：面板拿不到差异和行数，
 * 开的是窗口的话还会一直等到超时。设成空的就用 p4 自带的比较，只管面板自己跑的
 */
const OWN_DIFF = { P4DIFF: '', P4DIFFUNICODE: '', DIFF: '' }

/** 顺带跑的命令刚超时过就先不等（./stall.ts） */
const stall = createStall() // 模块状态：缓存，丢了重算
const gates = { p4: createGate(PARALLEL), svn: createGate(PARALLEL) } // 模块状态：运行时

export interface VcsResult {
  ok: boolean
  code: number | null
  stdout: Buffer
  stderr: string
  /** 没起来（没装 p4、不在 PATH 里） */
  spawnError?: string
  timedOut?: boolean
  /** 输出超过 maxBytes 被截断并结束了进程 */
  tooLarge?: boolean
  /** 服务器刚才没有响应，这次没跑：还有多少毫秒再试 */
  stalled?: number
}

export interface VcsExecOpts {
  stdin?: string
  timeoutMs?: number
  maxBytes?: number
  /**
   * 顺带跑的（存盘、Agent 改文件前后的自动签出）写工作区根：服务器刚等到超时过就不再等，马上按连不上返回。
   * 用户自己点的（刷新历史、提交）不写，照常等满
   */
  auto?: string
}

export function vcsExec(cmd: VcsCmd, args: string[], cwd: string, o: VcsExecOpts = {}): Promise<VcsResult> {
  // 排到了才看：排队的时候前面的可能刚好超时
  return gates[cmd](() => (o.auto ? runAuto(cmd, args, cwd, o, o.auto) : runSafe(cmd, args, cwd, o)))
}

async function runSafe(cmd: VcsCmd, args: string[], cwd: string, o: VcsExecOpts) {
  // Windows 上有的起不来（spawn UNKNOWN）是直接抛的，不走 error 事件：也按起不来算，不让存盘跟着失败
  const r = await runOnce(cmd, args, cwd, o).catch((e: Error): VcsResult => {
    return { ok: false, code: null, stdout: Buffer.alloc(0), stderr: '', spawnError: e.message }
  })
  // p4 set 只读本机设置、不连服务器，跑通了说明不了什么
  if (r.ok && args[0] !== 'set') stall.alive(cwd)
  return r
}

async function runAuto(cmd: VcsCmd, args: string[], cwd: string, o: VcsExecOpts, root: string): Promise<VcsResult> {
  const { wait, limit } = stall.check(root)
  if (wait) return { ok: false, code: null, stdout: Buffer.alloc(0), stderr: '', stalled: wait }
  const timeoutMs = Math.min(o.timeoutMs ?? DEFAULT_TIMEOUT_MS, limit ?? Infinity)
  const started = Date.now()
  const r = await runSafe(cmd, args, cwd, { ...o, timeoutMs })
  stall.settle(root, { timedOut: r.timedOut, stderr: r.stderr, ms: Date.now() - started })
  return r
}

function runOnce(cmd: VcsCmd, args: string[], cwd: string, o: VcsExecOpts): Promise<VcsResult> {
  const max = o.maxBytes ?? VCS_MAX_BYTES
  return new Promise((resolve) => {
    const out: Buffer[] = []
    let size = 0
    let err = ''
    let timedOut = false
    let tooLarge = false
    let done = false
    const finish = (r: Omit<VcsResult, 'stdout' | 'stderr' | 'timedOut' | 'tooLarge'>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({
        ...r,
        stdout: Buffer.concat(out),
        stderr: err,
        ...(timedOut && { timedOut }),
        ...(tooLarge && { tooLarge }),
      })
    }
    const child = spawn(cmd, args, {
      cwd,
      // PWD 跟着 cwd：p4 在 Unix 上按 PWD（不是进程的 cwd）找 .p4config
      env: { ...childEnv([]), ...(cmd === 'p4' && OWN_DIFF), PWD: cwd },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    child.stdout.on('data', (d: Buffer) => {
      size += d.length
      if (size > max) {
        tooLarge = true
        child.kill()
        return
      }
      out.push(d)
    })
    child.stderr.on('data', (d: Buffer) => {
      if (err.length < 1_000_000) err += d.toString('utf8')
    })
    child.on('error', (e) => finish({ ok: false, code: null, spawnError: e.message }))
    child.on('close', (code) => finish({ ok: code === 0 && !timedOut && !tooLarge, code }))
    child.stdin.on('error', () => {
      // 进程先退出时写 stdin 会 EPIPE：结果按退出码算
    })
    child.stdin.end(o.stdin ?? '')
  })
}

/** vcsWhy 那一句（或 p4 自己的报错）说的是服务器连不上、没有响应：现在再试也没用，过一会儿再说 */
export const vcsDown = (why: string) =>
  /没有响应|超时没有结束|connect to server failed|tcp (?:connect|receive|send)/i.test(why)

/** 失败时给人看的一句原因：命令自己的 stderr 优先 */
export function vcsWhy(cmd: VcsCmd, args: string[], r: VcsResult) {
  const sub = (args[0] === '-ztag' ? args[1] : args[0]) ?? ''
  if (r.spawnError) return `${cmd} 启动失败：${r.spawnError}`
  if (r.stalled)
    return `${cmd} ${sub}：服务器刚才一直没有响应，先不等了，约 ${Math.ceil(r.stalled / 1000)} 秒后自动再试`
  if (r.timedOut) return `${cmd} ${sub}：超时没有结束`
  if (r.tooLarge) return `${cmd} ${sub}：输出太大`
  return `${cmd} ${sub}：${r.stderr.trim() || `退出码 ${r.code}`}`
}
