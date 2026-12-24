/**
 * 改不了一个配置文件的原因。只带原因的代号和补充，不带给人看的整句：清理脚本没有界面语言，
 * 整句由用的地方拼（../pointers/messages.ts、../unmount-cli.ts）
 */
export type FileErrorCode =
  /** 读不通：JSON / TOML 有错，或者不是 UTF-8；detail 是哪里错 */
  | 'unreadable'
  /** 要往里写的那一层不是对象 / 数组 / 表；detail 是键路径 */
  | 'shape'
  /** 要接一组的 TOML 数组写成了行内的（a = [ … ]、上级是 { … }），接不上去；detail 是数组的名字 */
  | 'inline'

export class FileError extends Error {
  readonly code: FileErrorCode
  readonly detail: string
  constructor(code: FileErrorCode, detail: string) {
    super(`${code}: ${detail}`)
    this.name = 'FileError'
    this.code = code
    this.detail = detail
  }
}
