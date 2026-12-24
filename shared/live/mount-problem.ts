import type { MountProblemCode } from '../mounts/schema.ts'

/** 挂载到 Agent 的几处出了问题（server/mounts/check.ts 启动时查）：一个 Agent 一条，页面弹一次提示 */
export interface MountAlert {
  cli: string
  name: string
  codes: MountProblemCode[]
}
