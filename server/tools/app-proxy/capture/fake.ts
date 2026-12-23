/** 测试用的接管组件（AGENT_PANEL_APP_CAPTURE=fake）：不碰系统，装、卸、换名单都马上成 */
import type { CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'
import { ensureKernel } from '../packages.ts'
import { abortable } from '../../../exec/abortable.ts'
import type { StepPatch } from '../../step-job.ts'
import type { CaptureEngine } from './types.ts'

// 模块状态：会话，假装装没装；fake-installed 表示一开始就装好了
let installed = process.env.AGENT_PANEL_APP_CAPTURE === 'fake-installed'
let programs = 0 // 模块状态：会话，名单里有几个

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
      ? { ...base, state: programs ? 'running' : 'stopped', guard: 'on' }
      : { ...base, version: '', state: 'missing', guard: 'missing' },
  install: async (step, signal) => {
    await ensureKernel({ onPercent: () => {}, onSource: () => {}, signal })
    await walk(['kernel'], step, signal)
    await walk(['driver', 'guard'], step)
    installed = true
  },
  uninstall: async (step) => {
    await walk(['guard', 'driver'], step)
    installed = false
  },
  apply: async (config) => {
    programs = config.programs.length
  },
  watch: () => {},
}
