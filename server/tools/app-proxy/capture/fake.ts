/**
 * 测试用的接管组件（AGENT_PANEL_APP_CAPTURE=fake）：不碰系统，装、卸、换名单都马上成。
 * 内核平时由面板自己起；AGENT_PANEL_APP_KERNEL_PIPE 指到一个假服务时交给它跑（scripts/app-proxy/fake-kernel-service.mjs）
 */
import type { CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'
import { ensureKernel } from '../packages.ts'
import { abortable } from '../../../exec/abortable.ts'
import type { StepPatch } from '../../step-job.ts'
import type { CaptureEngine } from './types.ts'

const MODE = process.env.AGENT_PANEL_APP_CAPTURE
// 模块状态：会话，假装装没装；fake-installed 一开始就装好了，fake-old 装着的是第 1 版
let installed = MODE === 'fake-installed' || MODE === 'fake-old'
let old = MODE === 'fake-old' // 模块状态：会话，重新安装一次就是新的
let programs = 0 // 模块状态：会话，名单里有几个

const PIPE = process.env.AGENT_PANEL_APP_KERNEL_PIPE || ''

/** 每一步假装做多久；界面检查要赶在做完之前点取消时调长 */
const STEP_MS = Number(process.env.AGENT_PANEL_APP_CAPTURE_STEP_MS) || 150
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function walk(ids: string[], step: StepPatch, signal?: AbortSignal) {
  for (const id of ids) {
    step(id, { state: 'run' })
    await abortable(signal, wait(STEP_MS))
    step(id, { state: 'ok' })
  }
}

/** 真的装驱动时停不下来，照着做 */
const stuck = (id: string) => ({ id, title: id, noCancel: '正在装或卸驱动，中途停不下来' })

const base = { supported: true, engine: 'ProxiFyre', version: '2.11.0', detail: '' }

export const fakeCapture: CaptureEngine = {
  id: 'fake',
  supported: () => true,
  installSteps: () => [{ id: 'kernel', title: 'kernel' }, ...['driver', 'guard'].map(stuck)],
  uninstallSteps: () => ['guard', 'driver'].map(stuck),
  status: async (): Promise<CaptureStatus> =>
    installed
      ? {
          ...base,
          state: programs ? 'running' : 'stopped',
          detail: old ? '接管组件要更新一次' : '',
          guard: 'on',
          full: !old,
        }
      : { ...base, version: '', state: 'missing', guard: 'missing', full: false },
  install: async (step, signal) => {
    await ensureKernel({ onPercent: () => {}, onSource: () => {}, signal })
    await walk(['kernel'], step, signal)
    await walk(['driver', 'guard'], step)
    installed = true
    old = false
  },
  uninstall: async (step) => {
    await walk(['guard', 'driver'], step)
    installed = false
  },
  apply: async (config) => {
    programs = config.programs.length
  },
  kernelService: async () => (PIPE && installed ? { pipe: PIPE, why: async () => '假服务没在听' } : undefined),
  watch: () => {},
}
