/**
 * 在 tmux 里开真的 Claude Code / Codex 界面，按键、看屏幕：确认窗口弹没弹、按 Esc 会怎样，不开界面核不到（outside-facts.mjs 用）。
 * 用自己的一个 tmux 服务（-L），不碰用户开着的；没装 tmux（Windows、精简的容器）时 hasTmux 是 false，那几条跳过
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { binOf } from './harness.mjs'

const SOCKET = `real-cli-${process.pid}`
const tmux = (...args) => spawnSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' })
export const hasTmux = () => spawnSync('tmux', ['-V']).status === 0

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const quote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`

/** 头一次开界面要点的那些（主题、信任这个目录、用不用这个 key）先替用户答好 */
const PREPARE = {
  claude: ({ home, cwd }) => {
    const file = path.join(home, '.claude.json')
    let had = {}
    try {
      had = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // 还没跑过，从空的写起
    }
    const project = { ...had.projects?.[cwd], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
    writeFileSync(
      file,
      JSON.stringify({
        ...had,
        hasCompletedOnboarding: true,
        theme: 'dark',
        customApiKeyResponses: { approved: ['sk-mock'], rejected: [] },
        projects: { ...had.projects, [cwd]: project },
      }),
    )
    // IS_SANDBOX：容器里多半是 root，不写它不让跑
    return { args: [], env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', IS_SANDBOX: '1' } }
  },
  codex: ({ home, cwd }) => {
    const file = path.join(home, '.codex/config.toml')
    mkdirSync(path.dirname(file), { recursive: true })
    const table = `[projects.${JSON.stringify(cwd)}]`
    const had = existsSync(file) ? readFileSync(file, 'utf8') : ''
    // 信任目录只认配置文件里写的，-c 传的不算
    if (!had.includes(table)) writeFileSync(file, `${had}\n\n${table}\ntrust_level = "trusted"\n`)
    return { args: ['-c', 'check_for_update_on_startup=false'], env: {} }
  },
}

/** 开着的时候可能自己冒出来、挡在前面的（换新模型的推荐）：看到就按这几个键过掉 */
const SKIP = {
  claude: [],
  codex: [[/Use existing model/, ['Down', 'Enter']]],
}

/** 用这个用户目录起的进程全停掉：Codex 的后台进程不跟着界面退（关了界面它还带着 MCP 进程活几天） */
function stopAll(home) {
  if (process.platform !== 'linux') return
  for (const pid of readdirSync('/proc').filter((x) => /^\d+$/.test(x) && Number(x) !== process.pid))
    try {
      // 面板服务的用户目录也是它：只停命令行里是这个 CLI、或者转接程序的
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (env.includes(`HOME=${home}`) && env.includes('REAL_CLI_TUI=1') && cmd) process.kill(Number(pid), 'SIGKILL')
    } catch {
      // 刚好退了
    }
}

/** 开一个界面，text 是一打开就发的那句话。args、env 是连到假接口要用的 */
export async function openTui(kind, { home, cwd, text, args, env }) {
  const ready = PREPARE[kind]({ home, cwd })
  const name = `t${Date.now()}`
  const vars = {
    PATH: process.env.PATH,
    HOME: home,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    REAL_CLI_TUI: '1',
    ...env,
    ...ready.env,
  }
  const cmd = [
    'env -i',
    ...Object.entries(vars).map(([k, v]) => `${k}=${quote(v)}`),
    ...[binOf(kind), ...args, ...ready.args, text].map(quote),
  ]
  const r = tmux('new-session', '-d', '-s', name, '-x', '150', '-y', '50', '-c', cwd, cmd.join(' '))
  if (r.status) throw new Error(`tmux 起不来：${r.stderr}`)
  const screen = () => tmux('capture-pane', '-p', '-t', name).stdout.replace(/\n\s*\n+/g, '\n')
  /** 按几个键（tmux 的键名），一个一个按：连着发的 Codex 会当成粘贴 */
  const keys = async (...ks) => {
    for (const k of ks) {
      tmux('send-keys', '-t', name, k)
      await sleep(400)
    }
  }
  /** 等屏幕上出现（gone 时是消失） */
  const until = async (re, { what = String(re), ms = 60_000, gone = false } = {}) => {
    for (const end = Date.now() + ms; ; await sleep(200)) {
      const now = screen()
      if (re.test(now) !== gone) return now
      const skip = SKIP[kind].find(([x]) => x.test(now))
      if (skip) await keys(...skip[1])
      if (Date.now() > end)
        throw new Error(`界面上等了 ${ms / 1000} 秒没${gone ? '收掉' : '看到'}${what}：\n${now.slice(-1500)}`)
    }
  }
  return {
    screen,
    until,
    keys,
    /** 在输入框里打一句发出去 */
    type: async (s) => {
      tmux('send-keys', '-t', name, '-l', s)
      await sleep(600)
      tmux('send-keys', '-t', name, 'Enter')
    },
    close: () => {
      tmux('kill-session', '-t', name)
      stopAll(home)
    },
  }
}
