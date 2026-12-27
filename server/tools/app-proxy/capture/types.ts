/**
 * 接管组件的接口：把名单里的程序的连接转进内核的本机端口，它停着时要拦住这些程序。
 * 一期只有 Windows（windows.ts）；以后做 macOS、Linux 时照这个接口加一个，在 index.ts 登记
 */
import type { AppProxyConfig, CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'
import type { StepDef, StepPatch } from '../../step-job.ts'
import type { KernelServiceAt } from '../kernel-service.ts'

export interface CaptureEngine {
  id: string
  /** 这台电脑能不能用它 */
  supported: () => boolean
  /** 装、卸分几步，标题直接显示；停不下来的步骤写明原因 */
  installSteps: () => StepDef[]
  uninstallSteps: () => StepDef[]
  status: () => Promise<CaptureStatus>
  /** 出错抛出能直接显示的原因。signal：取消了就停下；进到停不下来的步骤之前先看一眼它 */
  install: (step: StepPatch, signal: AbortSignal) => Promise<void>
  uninstall: (step: StepPatch) => Promise<void>
  /**
   * 按名单重新配置；返回时已经生效（名单里的程序要么走内核、要么连不上）。
   * others 是电脑上别的代理软件的本机端口，名单里的程序也不许连
   */
  apply: (config: AppProxyConfig, others: number[]) => Promise<void>
  /** 装了能跑内核的系统服务时，说在哪；没装、装的是旧版时没有，那就由面板自己起内核 */
  kernelService?: () => Promise<KernelServiceAt | undefined>
  /** 组件自己的日志放在哪个文件夹 */
  logDir?: string
  /** 组件的状态变了就回调 */
  watch: (changed: () => void) => void
}
