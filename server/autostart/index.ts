/** 开机自动启动面板（ADR 0114）：按平台注册，现在只有 Windows（当前用户的启动项，不要管理员权限）。别的平台 supported 是 false */
import type { AutostartState } from '../../shared/autostart/schema.ts'
import { t } from '../../shared/i18n.ts'
import { log } from '../log.ts'
import { packaged } from '../paths/app.ts'
import { windowsAutostart } from './windows.ts'

/** 加一个平台：实现这两个方法，在 PLATFORMS 里加一行 */
export interface AutostartPlatform {
  state: () => Promise<AutostartState>
  /** 没改成就抛错，写清原因 */
  set: (on: boolean) => Promise<void>
}

const PLATFORMS: Partial<Record<NodeJS.Platform, () => AutostartPlatform>> = { win32: () => windowsAutostart() }

/** 这份面板能不能由开关管；不能的说清楚为什么、怎么办 */
function pick(): AutostartPlatform | AutostartState {
  // 用 install-service.sh 装成了系统服务：登录后本来就会起来，不归这个开关管
  if (process.env.AGENT_PANEL_SUPERVISED)
    return { supported: false, on: true, why: t('已经作为系统服务开机启动，不用再开') }
  if (!packaged()) return { supported: false, on: false, why: t('这份面板是从源码运行的，装正式版才能开机启动') }
  const make = PLATFORMS[process.platform]
  if (make) return make()
  const cmd = './install-service.sh install'
  return { supported: false, on: false, why: t('在面板目录里运行 {cmd}，登录后就会自动在后台运行', { cmd }) }
}

export async function autostartState(): Promise<AutostartState> {
  const p = pick()
  return 'set' in p ? p.state() : p
}

export async function setAutostart(on: boolean): Promise<AutostartState> {
  const p = pick()
  if (!('set' in p)) throw new Error(p.why)
  await p.set(on)
  log.info('autostart', on ? '已打开开机自动启动' : '已关掉开机自动启动')
  return p.state()
}
