/** 「添加程序」弹窗里的名单：面板里的 Agent、本机装的第三方程序、正在运行的程序，带图标 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { CLIS, type CliDefinition } from '../../../shared/clis.ts'
import { cliSettings } from '../../../shared/settings.ts'
import type { Settings } from '../../../shared/schema.ts'
import { installedApps, runningApps, sameExe, type RawApps } from '../../../shared/tools/app-proxy/installed.ts'
import type { AppCandidate, AppCandidates, AppProxyProgram } from '../../../shared/tools/app-proxy/schema.ts'
import type { Proc } from '../../../shared/tools/app-proxy/strays.ts'
import { resolveCommand } from '../../cli/source.ts'
import { getSettings } from '../../settings.ts'
import { readIcons, readInstalled, readProcesses, readRunning } from './apps-windows.ts'
import { loadConfig } from './store.ts'

/** 链接换成真实位置：系统按真实位置认程序（nvm 的 nodejs 文件夹就是一个链接） */
export function realExe(file: string) {
  try {
    return realpathSync.native(file)
  } catch {
    // 文件不在了、没权限读：按原路径用
    return file
  }
}

function findFile(dir: string, name: string, depth: number): string {
  let list
  try {
    list = readdirSync(dir, { withFileTypes: true })
  } catch {
    // 没有这个目录
    return ''
  }
  const hit = list.find((e) => e.isFile() && e.name.toLowerCase() === name)
  if (hit) return path.join(dir, hit.name)
  if (!depth) return ''
  for (const e of list) {
    if (!e.isDirectory() || e.name === 'node_modules') continue
    const f = findFile(path.join(dir, e.name), name, depth - 1)
    if (f) return f
  }
  return ''
}

/**
 * npm 装的 CLI 里真正联网的程序。命令本身是 .cmd 或一段 node 脚本，程序在包自己的目录里，
 * 或者在按平台分的包里（@openai/codex 的程序在 @openai/codex-win32-x64 里）
 */
export function nativeInPackage(
  npmDir: string,
  def: Pick<CliDefinition, 'command' | 'npmPackage'>,
  arch = process.arch,
) {
  if (!def.npmPackage) return ''
  const name = `${def.command}.exe`
  const modules = path.join(npmDir, 'node_modules')
  const own = path.join(modules, def.npmPackage)
  const scope = path.dirname(def.npmPackage)
  const base = path.basename(def.npmPackage)
  const dirs = [own]
  for (const root of [path.join(own, 'node_modules', scope), path.join(modules, scope)])
    dirs.push(path.join(root, `${base}-win32-${arch}`))
  for (const d of dirs) {
    const f = findFile(d, name, 5)
    if (f) return f
  }
  return ''
}

/** 这个 CLI 真正联网的可执行文件；why 是不能单独接管的原因 */
export function cliExe(def: CliDefinition, settings: Settings): { exe: string; why: string } {
  const file = resolveCommand(cliSettings(settings, def.id).command)
  if (!file) return { exe: '', why: t('没装') }
  if (process.platform !== 'win32') return { exe: realExe(file), why: '' }
  if (/\.exe$/i.test(file)) return { exe: realExe(file), why: '' }
  const exe = nativeInPackage(path.dirname(file), def)
  return exe ? { exe: realExe(exe), why: '' } : { exe: '', why: t('它跑在 node.exe 里，没法和别的 Node 程序分开接管') }
}

function agentCandidates(settings: Settings): AppCandidate[] {
  return CLIS.map((def) => {
    const { exe, why } = cliExe(def, settings)
    return { name: def.name, exe, cli: def.id, publisher: '', icon: '', why }
  }).filter((a) => a.exe || a.why !== t('没装'))
}

// 模块状态：缓存，图标按路径记着，丢了重取
const icons = new Map<string, string>()

/** 取图标：没取过的一次取完；不影响列表本身，取不到就用默认图标 */
export async function iconsOf(files: string[]): Promise<Record<string, string>> {
  const need = files.filter((f) => !icons.has(f)).slice(0, 400)
  if (need.length && process.platform === 'win32') {
    const got = (await readIcons(need)) ?? {}
    for (const f of need) icons.set(f, got[f] ? `data:image/png;base64,${got[f]}` : '')
  }
  return Object.fromEntries(files.map((f) => [f, icons.get(f) ?? '']))
}

/** 测试时给一份假的（AGENT_PANEL_FAKE_APPS 是 JSON 文件，跑着也能改）：Linux 上没有 C 盘，gone 之外的都当成在 */
interface FakeApps {
  installed: RawApps
  running: { exe: string; name?: string; id?: number; parent?: number }[]
  gone?: string[]
}
const fakeRaw = () => {
  const file = process.env.AGENT_PANEL_FAKE_APPS
  return file ? (JSON.parse(readFileSync(file, 'utf8')) as FakeApps) : null
}

export function appExists(file: string) {
  const fake = fakeRaw()
  return fake ? !fake.gone?.includes(file) : existsSync(file)
}

function fakeApps(): Pick<AppCandidates, 'installed' | 'running' | 'note'> | null {
  const raw = fakeRaw()
  if (!raw) return null
  return { installed: installedApps(raw.installed), running: runningApps(raw.running, raw.installed.windir), note: '' }
}

/** 正在跑的全部进程；读不出来是 null */
export async function readProcs(programs: AppProxyProgram[]): Promise<Proc[] | null> {
  const fake = fakeRaw()
  if (fake) return fake.running.map((r, i) => ({ id: r.id ?? 1000 + i, parent: r.parent ?? 0, at: 0, ...r }))
  if (process.platform !== 'win32') return null
  return (await readProcesses(programs.map((a) => path.win32.basename(a.exe))))?.rows ?? null
}

/** 这个文件是不是面板里某个 Agent 用的那一份：是的话启动它时要去掉它自带的代理设置 */
export const cliOfExe = async (exe: string) =>
  agentCandidates(await getSettings()).find((a) => a.exe && sameExe(a.exe, exe))?.cli ?? ''

export async function candidates(): Promise<AppCandidates> {
  const settings = await getSettings()
  const agents = agentCandidates(settings)
  const fake = fakeApps()
  if (fake) return { agents, ...fake }
  if (process.platform !== 'win32')
    return { agents, installed: [], running: [], note: t('现在只会读 Windows 上装的程序') }
  const [raw, run] = await Promise.all([readInstalled(), readRunning()])
  // 面板自己、Agent 用的可执行文件不在下面两组里重复出现
  const skip = [process.execPath, ...agents.map((a) => a.exe).filter(Boolean)]
  const fresh = (a: AppCandidate) => !skip.some((s) => sameExe(s, a.exe)) && existsSync(a.exe)
  return {
    agents,
    installed: raw ? installedApps(raw).filter(fresh) : [],
    running: run ? runningApps(run.rows, run.windir).filter(fresh) : [],
    note: raw ? '' : t('没读到本机装的程序，可以在「正在运行」里选，或者浏览文件'),
  }
}

/** 名单里有哪些 Agent：面板启动它们时去掉自带的代理设置，免得绕开这里 */
// 模块状态：缓存，名单变了就更新（actions.ts）
let captured = new Set<string>()
export const setCapturedClis = (ids: string[]) => {
  captured = new Set(ids)
}
const NO_OWN_PROXY = [
  ...['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].map((key) => ({
    key,
    value: '',
  })),
  // 有的 CLI（Codex）没有环境变量时会去读 Windows 的系统代理，写上「全部不走代理」才不读
  ...['NO_PROXY', 'no_proxy'].map((key) => ({ key, value: '*' })),
]
export const capturedCliEnv = (cliId: string) => (captured.has(cliId) ? NO_OWN_PROXY : [])

export async function refreshCapturedClis(active: boolean) {
  const { programs } = await loadConfig()
  setCapturedClis(active ? programs.map((p) => p.cli).filter(Boolean) : [])
}
