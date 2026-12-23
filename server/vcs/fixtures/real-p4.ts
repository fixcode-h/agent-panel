/**
 * 测试用的真 P4：在临时目录里起一个真的 p4d，建工作区、放进几种容易出错的文件；另开一个工作区就是「同事」。
 * 单测和端到端分片共用，用法见 docs/modules/vcs/README.md「用真的 P4 测」。
 *
 * 为什么要它：P4 的单测以前全是手写的假应答，p4 的真实写法（退出码、写在哪个流、字段层级）和手写的不一样时
 * 测试照样是绿的，只有用户能碰到。
 *
 * - 程序不进仓库：AGENT_PANEL_E2E_P4_BIN 指的目录、`npm run test:p4 -- --install` 下到 .tmp/p4 的、PATH 里的，按这个顺序找；
 *   都没有时 noP4 是一句说明，单测拿它当 skip 的原因，端到端分片用它报「跳过」——不能悄悄当成测过了
 * - 只听 127.0.0.1，数据全在系统临时目录，stop() 停掉并删掉。没有授权文件的 p4d 允许 5 个用户、20 个工作区，够用
 * - 面板和假 CLI 跑的 p4 是 bin/ 里的包装脚本（记下跑过的命令、可以变慢），测试自己用的 ws.p4() 直接跑真程序，不受它影响
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseZtag } from '../../p4-split.ts'
import { p4Esc, p4Special, p4Unesc } from '../p4-path.ts'

/** `npm run test:p4 -- --install` 下到这里（.tmp 不进仓库） */
export const P4_INSTALL_DIR = fileURLToPath(new URL('../../../.tmp/p4/', import.meta.url))

/** 目录里的 p4d 是哪一版（2025.1）；没有 p4、p4d 时是空串 */
function versionIn(dir: string) {
  if (!['p4', 'p4d'].every((f) => existsSync(path.join(dir, f)))) return ''
  const r = spawnSync(path.join(dir, 'p4d'), ['-V'], { encoding: 'utf8' })
  return /^Rev\. [^/]+\/[^/]+\/([\d.]+)/m.exec(r.stdout ?? '')?.[1] ?? '未知版本'
}

/** 2026 起的 p4d 一定要每个用户先设密码、换过一次才能用，这里没做 */
const SUPPORTED = (version: string) => version >= '2024' && version < '2026'

function findP4() {
  const dirs = [process.env.AGENT_PANEL_E2E_P4_BIN, P4_INSTALL_DIR, ...(process.env.PATH ?? '').split(path.delimiter)]
  const all = [...new Set(dirs.filter((d): d is string => !!d))].map((dir) => ({ dir, version: versionIn(dir) }))
  const usable = all.find((x) => SUPPORTED(x.version))
  return {
    dir: usable && path.resolve(usable.dir),
    version: usable?.version,
    other: all.find((x) => x.version)?.version,
  }
}
const found: Partial<ReturnType<typeof findP4>> = process.platform === 'win32' ? {} : findP4()

/** 用的是哪一版 p4d */
export const p4Version = found.version

const INSTALL = '要测：npm run test:p4 -- --install（从 Perforce 官方站点下 p4 和 p4d 到 .tmp/p4）'

/** 不能跑的原因；能跑是 false。直接当 node:test 的 skip 用 */
export const noP4 =
  process.platform === 'win32'
    ? '真 P4 的测试要在 Linux / macOS / WSL 里跑（包装脚本是 shell 脚本），这次没有测'
    : found.dir
      ? false
      : found.other
        ? `本机的 p4d 是 ${found.other}，测试工具只支持 2024.1–2025.x，真 P4 上的行为这次没有测。${INSTALL}`
        : `本机没有 p4d，真 P4 上的行为这次没有测。${INSTALL}`

export interface P4Result {
  code: number | null
  out: string
  err: string
}

/** 要提交的内容：字符串、二进制；null 是删掉这个文件 */
export type P4Files = Record<string, string | Buffer | null>

/** 一个工作区。rel 都是相对工作区根目录的路径，写原样的文件名（带 @ # % 也不用转义） */
export interface P4Ws {
  name: string
  user: string
  /** 工作区根目录：里面有 .p4config，p4 和面板都按它认工作区 */
  root: string
  at(rel: string): string
  read(rel: string): Buffer
  /** 照普通用户写文件：只读的会报错（测试常用 root 跑，系统不拦） */
  write(rel: string, content: string | Buffer): void
  /** 用这个工作区的身份跑一条 p4，出错不抛 */
  p4(args: string[], input?: string): P4Result
  /** 同上，出错就抛：准备数据用，免得前提没成立还接着往下测 */
  must(args: string[], input?: string): string
  /** 这个工作区打开着的文件：相对路径 → 动作，不在默认 changelist 里的写成「动作@编号」 */
  opened(): Record<string, string>
  /** 改（或新加、删掉）几个文件并提交，返回 changelist 编号 */
  submit(files: P4Files, desc?: string): string
  /** 库里最新版的内容；没有或已删除返回 undefined */
  depot(rel: string): string | undefined
}

export interface RealP4 {
  /** 临时目录，工作区和数据库都在里面 */
  base: string
  /** 服务器地址（P4PORT） */
  port: string
  /** 给面板服务、单测进程用的环境变量：PATH 最前面是包装脚本，去掉了本机自己的 P4 设置 */
  env: Record<string, string>
  /** 建一个工作区并同步。不写 user 就和工作区同名（换个名字就是同事），view 默认只有主干 //depot/main */
  workspace(name: string, o?: { user?: string; options?: string; stream?: string; view?: string[] }): P4Ws
  /** 服务器停掉（马上报连不上）/ 重新起来 */
  down(): Promise<void>
  up(): Promise<void>
  /** 服务器收了连接不回话（挂起整个 p4d）；resume 恢复 */
  hang(): void
  resume(): void
  /** 面板跑的每条 p4 都先等这么久；0 是恢复正常 */
  slow(ms: number): void
  /** 面板跑过的 p4 命令（参数数组），after 是从第几条开始 */
  calls(after?: number): string[][]
  stop(): Promise<void>
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

/** 本机自己的 P4 设置（P4PORT、P4CLIENT……）一律不带：测试绝不能连到真的服务器上 */
const withoutP4 = (env: NodeJS.ProcessEnv) =>
  Object.fromEntries(Object.entries(env).filter(([k, v]) => !/^P4/i.test(k) && v !== undefined)) as Record<
    string,
    string
  >

/** 起一个 p4d。nocase：服务器不分大小写（Windows 上的 p4d 都是这样，Linux 默认区分） */
export async function startP4(o: { nocase?: boolean } = {}): Promise<RealP4> {
  if (noP4) throw new Error(noP4)
  const real = found.dir!
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-panel-p4d-')))
  const dir = (name: string) => {
    const d = path.join(base, name)
    mkdirSync(d, { recursive: true })
    return d
  }
  const [db, bin, home, ctl] = [dir('db'), dir('bin'), dir('home'), dir('ctl')]
  const port = `127.0.0.1:${await freePort()}`
  const log = path.join(ctl, 'calls.log')
  // exec：结束这个进程就是结束 p4 本身，不会留下还占着管道的子进程
  writeFileSync(
    path.join(bin, 'p4'),
    `#!/bin/sh
{ printf '%s\\037' "$@"; printf '\\n'; } >> '${log}'
[ "$1" != set ] && [ -f '${ctl}/slow' ] && sleep "$(cat '${ctl}/slow')"
exec '${path.join(real, 'p4')}' "$@"
`,
  )
  chmodSync(path.join(bin, 'p4'), 0o755)
  // P4ENVIRO、P4TICKETS 指到临时目录：不读也不写用户主目录里的 P4 设置和登录
  const p4Env = {
    P4CONFIG: '.p4config',
    P4ENVIRO: path.join(home, '.p4enviro'),
    P4TICKETS: path.join(home, '.p4tickets'),
  }
  const env = { ...withoutP4(process.env), ...p4Env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` }
  const exec = (args: string[], cwd: string, input?: string, who: Record<string, string> = {}): P4Result => {
    const r = spawnSync(path.join(real, 'p4'), args, {
      cwd,
      env: { ...env, ...who, PWD: cwd },
      input: input ?? '',
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    })
    if (r.error) throw r.error
    return { code: r.status, out: r.stdout, err: r.stderr.trim() }
  }

  let server: ChildProcess | undefined
  const up = async () => {
    // 不写日志和 journal：测试用不上，少写磁盘
    const args = ['-r', db, '-p', port, '-q', '-J', 'off', ...(o.nocase ? ['-C1'] : [])]
    let said = ''
    server = spawn(path.join(real, 'p4d'), args, {
      cwd: db,
      env: withoutP4(process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const child = server
    for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => (said += d.toString()))
    child.on('error', (e) => (said += e.message))
    // 用例没走到 stop() 时，不让它拖着测试进程不退出（进程退出时下面的 onExit 会停掉它）
    child.unref()
    for (const s of [child.stdout, child.stderr]) (s as unknown as net.Socket).unref()
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null || child.signalCode) break
      if (exec(['-p', port, 'info', '-s'], base).code === 0) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`p4d 没有起来：${said.trim() || `退出码 ${child.exitCode}`}`)
  }
  const down = async () => {
    const child = server
    server = undefined
    if (!child || child.exitCode !== null || child.signalCode) return
    child.ref()
    const gone = new Promise((r) => child.once('exit', r))
    // 挂起的进程收不到 SIGTERM，先恢复
    child.kill('SIGCONT')
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    await gone
    clearTimeout(force)
  }
  // 测试中途失败、进程退出时也不留下 p4d
  const onExit = () => {
    server?.kill('SIGKILL')
    // 刚结束的进程可能还在写最后几个文件
    rmSync(base, { recursive: true, force: true, maxRetries: 5 })
  }
  process.once('exit', onExit)
  await up()

  const workspace: RealP4['workspace'] = (name, w = {}) => {
    const root = path.join(base, name)
    mkdirSync(root, { recursive: true })
    const user = w.user ?? name
    writeFileSync(path.join(root, '.p4config'), `P4PORT=${port}\nP4USER=${user}\nP4CLIENT=${name}\n`)
    // 身份也放进环境变量：用例把 .p4config 删掉（测「没有配置文件」）以后，测试自己还能用这个工作区；有配置文件时以文件为准
    const who = { P4PORT: port, P4USER: user, P4CLIENT: name }
    const p4 = (args: string[], input?: string) => exec(args, root, input, who)
    const must = (args: string[], input?: string) => {
      const r = p4(args, input)
      if (r.code !== 0) throw new Error(`p4 ${args.join(' ')} 失败（${r.code}）：${r.err || r.out}`)
      return r.out
    }
    const view = w.stream
      ? [`Stream:\t${w.stream}`]
      : ['View:', ...(w.view ?? [`//depot/main/... //${name}/...`]).map((l) => `\t${l}`)]
    must(
      ['client', '-i'],
      [
        `Client:\t${name}`,
        `Owner:\t${user}`,
        `Root:\t${root}`,
        `Options:\t${w.options ?? 'noallwrite noclobber nocompress unlocked nomodtime normdir'}`,
        'SubmitOptions:\tsubmitunchanged',
        'LineEnd:\tlocal',
        ...view,
        '',
      ].join('\n'),
    )
    // 空库里没有文件可同步，p4 只在 stderr 说一句
    p4(['sync', '-q'])
    const at = (rel: string) => path.join(root, rel)
    const write = (rel: string, content: string | Buffer) => {
      const f = at(rel)
      if (existsSync(f) && !(statSync(f).mode & 0o200)) throw new Error(`EACCES: ${rel} 是只读的，没有签出`)
      mkdirSync(path.dirname(f), { recursive: true })
      writeFileSync(f, content)
    }
    const exists = (rel: string) => p4(['files', '-e', p4Esc(at(rel))]).out.includes(' - ')
    /** 库路径 → 相对工作区根的原样文件名 */
    const relOf = (clientFile: string) => p4Unesc(clientFile.replace(`//${name}/`, ''))
    const ws: P4Ws = {
      name,
      user,
      root,
      at,
      read: (rel) => readFileSync(at(rel)),
      write,
      p4,
      must,
      opened: () =>
        Object.fromEntries(
          parseZtag(p4(['-ztag', 'opened']).out)
            .filter((r) => r.clientFile)
            .map((r) => [relOf(r.clientFile), r.change === 'default' ? r.action : `${r.action}@${r.change}`]),
        ),
      submit(files, desc = '提交') {
        const made = must(['change', '-i'], `Change: new\n\nDescription:\n\t${desc}\n`)
        const num = /Change (\d+) created/.exec(made)![1]!
        for (const [rel, content] of Object.entries(files)) {
          const f = at(rel)
          const known = exists(rel)
          if (content === null) {
            must(['delete', '-c', num, p4Esc(f)])
            continue
          }
          if (known) must(['edit', '-c', num, p4Esc(f)])
          write(rel, content)
          if (!known) must(['add', '-c', num, ...(p4Special(f) ? ['-f'] : []), f])
        }
        return /Change (\d+) (?:submitted|renamed change (\d+))/.exec(must(['submit', '-c', num]))?.[2] ?? num
      },
      depot(rel) {
        // 已经删除的文件 print -q 什么都不说，和空文件分不开：先看有没有
        return exists(rel) ? must(['print', '-q', p4Esc(at(rel))]) : undefined
      },
    }
    return ws
  }

  return {
    base,
    port,
    env,
    workspace,
    down,
    up,
    hang: () => void server?.kill('SIGSTOP'),
    resume: () => void server?.kill('SIGCONT'),
    slow(ms) {
      const f = path.join(ctl, 'slow')
      if (ms > 0) writeFileSync(f, String(ms / 1000))
      else rmSync(f, { force: true })
    },
    calls: (after = 0) =>
      (existsSync(log) ? readFileSync(log, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .slice(after)
        .map((l) => l.split('\x1f').slice(0, -1)),
    async stop() {
      process.off('exit', onExit)
      await down()
      rmSync(base, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

/**
 * 样例文件：C++（换行 LF）、Lua、假的 .uasset（二进制）、中文和 @ # % 的文件名、名字里带「 - 」的、CRLF 行尾、
 * 一个去掉了只读的（text+w，能直接写但没签出）。同步下来除了最后一个都是只读的
 */
export const P4_SAMPLE = {
  'Game/Source/Hero.cpp': '#include "Hero.h"\n\nint Hp = 100;\nint Mp = 50;\n',
  'Game/Source/Hero.h': '#pragma once\nextern int Hp;\n',
  'Game/Script/main.lua': 'local M = {}\nfunction M.start()\n  return 1\nend\nreturn M\n',
  'Game/Content/Hero.uasset': Buffer.from([0xc1, 0x83, 0x2a, 0x9e, 0, 0, 0, 7, 1, 2, 3, 4, 0xff, 0xfe, 0, 9]),
  'Game/Config/配置@2x#1%.txt': '血量=100\n',
  'Game/Script/main - 副本.lua': 'return 1\n',
  'Game/Source/Win.cpp': 'int a;\r\nint b;\r\n',
  'Game/Config/Local.ini': '[local]\nlevel=1\n',
} satisfies P4Files

/** 最常用的开场：我的工作区带着样例文件，同事的工作区已经同步到同一版。项目目录是工作区根下的 Game/ */
export async function startP4Sample(o: { nocase?: boolean } = {}) {
  const p4 = await startP4(o)
  try {
    const me = p4.workspace('me')
    me.submit(P4_SAMPLE, '样例文件')
    const local = 'Game/Config/Local.ini'
    me.must(['edit', '-t', 'text+w', p4Esc(me.at(local))])
    me.must(['submit', '-d', '本机配置不设只读'])
    const mate = p4.workspace('mate')
    return { p4, me, mate, project: me.at('Game') }
  } catch (e) {
    await p4.stop()
    throw e
  }
}
