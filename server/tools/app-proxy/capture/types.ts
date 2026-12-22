/**
 * 接管组件的接口：把名单里的程序的连接转进内核的本机端口，它停着时要拦住这些程序。
 * 一期只有 Windows（windows.ts）；以后做 macOS、Linux 时照这个接口加一个，在 index.ts 登记
 */
import type { AppProxyConfig, AppProxyStep, CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'

export type StepPatch = (id: string, patch: Partial<AppProxyStep>, now?: boolean) => void

export interface CaptureEngine {
  id: string
  /** 这台电脑能不能用它 */
  supported: () => boolean
  /** 装、卸分几步，标题直接显示 */
  installSteps: () => Pick<AppProxyStep, 'id' | 'title'>[]
  uninstallSteps: () => Pick<AppProxyStep, 'id' | 'title'>[]
  status: () => Promise<CaptureStatus>
  /** 出错抛出能直接显示的原因 */
  install: (step: StepPatch) => Promise<void>
  uninstall: (step: StepPatch) => Promise<void>
  /**
   * 按名单重新配置；返回时已经生效（名单里的程序要么走内核、要么连不上）。
   * others 是电脑上别的代理软件的本机端口，名单里的程序也不许连
   */
  apply: (config: AppProxyConfig, others: number[]) => Promise<void>
  /** 组件自己的日志放在哪个文件夹 */
  logDir?: string
  /** 组件的状态变了就回调 */
  watch: (changed: () => void) => void
}
