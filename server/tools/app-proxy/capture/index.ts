/** 这台电脑用哪个接管组件；加新的系统在这里登记 */
import type { CaptureEngine } from './types.ts'
import { fakeCapture } from './fake.ts'
import { windowsCapture } from './windows.ts'

const ENGINES: CaptureEngine[] = [windowsCapture]

/** 没有能用的返回 undefined：页面说明现在只支持 Windows */
export const captureEngine = (): CaptureEngine | undefined =>
  process.env.AGENT_PANEL_APP_CAPTURE?.startsWith('fake') ? fakeCapture : ENGINES.find((e) => e.supported())
