/**
 * 「添加程序」里的本机程序：从 Windows 注册表的卸载项、开始菜单快捷方式、应用商店应用里整理出第三方程序，
 * 去掉 Windows 自带的、运行库、驱动、更新和卸载程序。只管整理，读注册表在 server/tools/app-proxy/apps-windows.ts。
 */
import type { AppCandidate } from './schema.ts'

/** PowerShell 读出来的原始数据 */
export interface RawApps {
  /** 系统目录，例如 C:\Windows */
  windir: string
  uninstall: {
    name: string
    publisher?: string
    /** DisplayIcon，常常就是主程序，后面可能带 ,0 */
    icon?: string
    /** InstallLocation */
    dir?: string
  }[]
  shortcuts: { name: string; target: string }[]
  store: { name: string; exe: string; publisher?: string; system?: boolean }[]
}

const norm = (p: string) => p.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
const base = (p: string) => p.replaceAll('/', '\\').split('\\').pop() ?? ''

/** 图标路径 → 可执行文件：去掉引号和后面的 ,0；不是 exe 的不要 */
export function exeOfIcon(icon: string) {
  const s = icon
    .trim()
    .replace(/,\s*-?\d+$/, '')
    .replace(/^"+|"+$/g, '')
    .trim()
  return /^[a-z]:\\.+\.exe$/i.test(s) ? s : ''
}

/** 不是给人用的程序：安装、卸载、更新、崩溃上报、运行库 */
const HELPER_EXE =
  /^(unins\w*|uninst\w*|uninstall\w*|.*uninstall(er)?|setup|install(er)?|.*[-_ ]?setup|update(r)?|.*updater|maintenancetool|crash\w*|.*crashpad\w*|vc_?redist.*|msiexec|rundll32|cmd|powershell|pwsh|explorer|wscript|cscript|control|mmc|hh|notepad)\.exe$/i

/**
 * Windows 自带的（有卸载项或快捷方式，但不是用户装的）。用户自己装的微软软件（VS Code、Visual Studio、Office）留着，
 * 它们也要联网，用户可能就是想让它们走代理
 */
const BUILT_IN =
  /^(microsoft edge( webview2.*| update)?|microsoft onedrive|onedrive|microsoft update health tools|windows (pc health|subsystem|security|media player).*|电脑健康状况检查|internet explorer|update for .*|security update .*)$/i
/** 运行库、SDK、驱动这类没有自己窗口的 */
const RUNTIME =
  /redistributable|\bruntime\b|targeting pack|\bsdk\b|windows software development kit|driver\b|驱动|运行库|hotfix|service pack|language pack|语言包|\(kb\d+\)/i

/** 安装包的缓存、系统目录里的不算程序 */
function badPlace(exe: string, windir: string) {
  const p = norm(exe)
  return (
    p.startsWith(`${norm(windir)}\\`) ||
    p.includes('\\package cache\\') ||
    p.includes('\\installshield installation information\\') ||
    p.includes('\\windows kits\\') ||
    p.includes('\\microsoft\\edge') ||
    p.includes('\\microsoft onedrive\\') ||
    p.includes('\\microsoft\\onedrive\\')
  )
}

const cleanName = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    // 「Discord 1.0.9」「7-Zip 24.08 (x64)」：版本和位数对挑程序没用
    .replace(/\s*\((x64|x86|64[- ]bit|32[- ]bit|user|用户|system)\)/gi, '')
    .replace(/\s+v?\d+(\.\d+){1,4}$/i, '')
    .trim()

/** 整理成一份名单：一个可执行文件一项，按名字排 */
export function installedApps(raw: RawApps): AppCandidate[] {
  const out = new Map<string, AppCandidate>()
  const usable = (name: string, exe: string) =>
    !!name && !!exe && !HELPER_EXE.test(base(exe)) && !badPlace(exe, raw.windir) && !BUILT_IN.test(name.trim())
  const add = (name: string, exe: string, publisher = '') => {
    const key = norm(exe)
    const old = out.get(key)
    if (old) {
      old.publisher ||= publisher
      return
    }
    out.set(key, { name: cleanName(name) || name, exe, cli: '', publisher, icon: '', why: '' })
  }
  const links = raw.shortcuts.filter((s) => usable(s.name, exeOfIcon(s.target)))
  for (const u of raw.uninstall) {
    if (!u.name || RUNTIME.test(u.name) || BUILT_IN.test(u.name.trim())) continue
    const dir = u.dir ? norm(u.dir.replace(/^"+|"+$/g, '')) : ''
    // 先信快捷方式：它指向用户平时打开的那个；没有时用卸载项的图标
    const link = dir.length > 3 ? links.filter((s) => norm(s.target).startsWith(`${dir}\\`)) : []
    const mine =
      link.find((s) => cleanName(s.name).toLowerCase() === cleanName(u.name).toLowerCase()) ??
      (link.length === 1 ? link[0] : undefined)
    const exe = mine ? mine.target : exeOfIcon(u.icon ?? '')
    if (usable(u.name, exe)) add(u.name, exe, u.publisher)
  }
  // 没有卸载项的（绿色软件自己建的快捷方式）、一套软件里的另外几个程序
  for (const s of links) if (!RUNTIME.test(s.name)) add(s.name, s.target)
  for (const s of raw.store) if (!s.system && usable(s.name, s.exe)) add(s.name, s.exe, s.publisher)
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' }))
}

/** 正在运行的程序：同一个文件只列一次，去掉系统的和已经在另外两组里的 */
export function runningApps(rows: { exe: string; name?: string }[], windir: string): AppCandidate[] {
  const out = new Map<string, AppCandidate>()
  for (const r of rows) {
    if (!r.exe || badPlace(r.exe, windir) || HELPER_EXE.test(base(r.exe)) || out.has(norm(r.exe))) continue
    const name = r.name?.trim() || base(r.exe).replace(/\.exe$/i, '')
    out.set(norm(r.exe), { name, exe: r.exe, cli: '', publisher: '', icon: '', why: '' })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' }))
}

export const sameExe = (a: string, b: string) => norm(a) === norm(b)
