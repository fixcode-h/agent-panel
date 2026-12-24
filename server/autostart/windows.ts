/**
 * Windows：写当前用户的启动项（注册表 Run），不要管理员权限。登录时起的是托盘程序 AgentPanel.exe，
 * 带 --startup：它让服务这一次不打开浏览器（scripts/tray/AgentPanel.cs）。
 * 更新面板时托盘程序是改名再放新的，路径不变，启动项不用跟着改
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { AutostartState } from '../../shared/autostart/schema.ts'
import { t } from '../../shared/i18n.ts'
import { parseRegValue, readRegText, runReg, type RunReg } from '../exec/registry.ts'
import { log } from '../log.ts'
import { appDir } from '../paths/app.ts'
import type { AutostartPlatform } from './index.ts'

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
/** 任务管理器「启动应用」里的开关记在这里：同名的值，第一个字节是奇数就是被禁用了 */
const APPROVED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
const NAME = 'AgentPanel'
const EXE = 'AgentPanel.exe'

/** 启动项那条命令里的程序：带引号取引号里的；没带的取到 .exe 为止（路径里可能有空格） */
const exeOf = (cmd: string) => cmd.match(/^\s*"([^"]+)"/)?.[1] ?? cmd.match(/^\s*(.+?\.exe)/i)?.[1] ?? cmd.trim()
const same = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase()

export function windowsAutostart({
  dir = appDir(),
  reg = runReg,
  exists = existsSync,
}: { dir?: string; reg?: RunReg; exists?: (file: string) => boolean } = {}): AutostartPlatform {
  const exe = path.win32.join(dir, EXE)

  const approval = async () => {
    const r = await reg(['query', APPROVED, '/v', NAME])
    return r.code === 0 ? parseRegValue(r.stdout, NAME) : undefined
  }
  const change = async (args: string[]) => {
    const r = await reg(args)
    if (r.code === 0) return
    log.warn('autostart', '开机启动项没改成', { args: args.slice(0, 4), code: r.code, error: r.spawnError })
    throw new Error(
      t('改不了开机启动项（{why}），可能被安全软件或公司的策略拦住了', {
        why: r.spawnError ?? (r.code === null ? t('没有响应') : t('退出码 {code}', { code: r.code })),
      }),
    )
  }

  async function state(): Promise<AutostartState> {
    if (!exists(exe)) return { supported: false, on: false, why: t('没找到启动程序：{file}', { file: exe }) }
    const cmd = await readRegText(reg, RUN, NAME)
    if (cmd === undefined) return { supported: true, on: false }
    const now = exeOf(cmd)
    if (!same(now, exe)) return { supported: true, on: false, other: now }
    const flag = await approval()
    const disabled = typeof flag === 'string' && Number.parseInt(flag.slice(0, 2), 16) % 2 === 1
    return { supported: true, on: !disabled, ...(disabled && { disabledBySystem: true }) }
  }

  async function set(on: boolean) {
    if (!on) {
      if ((await readRegText(reg, RUN, NAME)) !== undefined) await change(['delete', RUN, '/v', NAME, '/f'])
      return
    }
    if (!exists(exe)) throw new Error(t('没找到启动程序：{file}', { file: exe }))
    await change(['add', RUN, '/v', NAME, '/t', 'REG_SZ', '/d', `"${exe}" --startup`, '/f'])
    // 在任务管理器里禁用过的记录不删的话，写了启动项也不会起来
    if ((await approval()) !== undefined) await change(['delete', APPROVED, '/v', NAME, '/f'])
    // 有的安全软件不报错、写完就悄悄撤掉
    if (!(await state()).on) throw new Error(t('开机启动项写进去又没了，多半是被安全软件撤掉的'))
  }

  return { state, set }
}
