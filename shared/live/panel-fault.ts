/**
 * 没接住、但不用退出的错误（server/runtime/faults.ts 判的）推给页面的样子：
 * program 外部程序起不来，connect 端口、地址连不上，file 文件读写失败（磁盘满、没权限、被占用、不在了）
 */
export type FaultKind = 'program' | 'connect' | 'file'

export interface PanelFault {
  /** 同一种错误的身份：页面按它替换上一条提示，不堆一屏 */
  key: string
  kind: FaultKind
  /** 哪个程序、哪个地址、哪份文件；说不清时为空 */
  what: string
  /** 原始报错 */
  message: string
  /** 出现过几次（合并后的） */
  count: number
}
