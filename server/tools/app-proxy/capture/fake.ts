/** 测试用的接管组件（AGENT_PANEL_APP_CAPTURE=fake）：不碰系统，装、卸、换名单都马上成 */
import type { CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'
import { ensureKernel } from '../packages.ts'
import type { CaptureEngine, StepPatch } from './types.ts'

// 模块状态：会话，假装装没装；fake-installed 表示一开始就装好了
let installed = process.env.AGENT_PANEL_APP_CAPTURE === 'fake-installed'
let programs = 0 // 模块状态：会话，名单里有几个

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function walk(ids: string[], step: StepPatch) {
  for (const id of ids) {
    step(id, { state: 'run' })
    await wait(150)
    step(id, { state: 'ok' })
  }
}

const base = { supported: true, engine: 'ProxiFyre', version: '2.11.0', detail: '' }

export const fakeCapture: CaptureEngine = {
  id: 'fake',
  supported: () => true,
  installSteps: () => ['kernel', 'driver', 'guard'].map((id) => ({ id, title: id })),
  uninstallSteps: () => ['guard', 'driver'].map((id) => ({ id, title: id })),
  status: async (): Promise<CaptureStatus> =>
    installed
      ? { ...base, state: programs ? 'running' : 'stopped', guard: 'on' }
      : { ...base, version: '', state: 'missing', guard: 'missing' },
  install: async (step) => {
    await ensureKernel({ onPercent: () => {}, onSource: () => {} })
    await walk(['kernel', 'driver', 'guard'], step)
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
