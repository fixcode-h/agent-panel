import { createWriteStream } from 'node:fs'
import { reportFault } from '../runtime/faults.ts'

/**
 * 边跑边写的日志文件（工具的输出、托管进程的输出）。磁盘满、没权限、文件被占着时只丢这份日志：
 * 告诉用户一声，跑着的程序照常。直接用 createWriteStream 而不接 error，错误会冒成没接住的异常。
 * 出错之后流自己关掉，后面的 write 不做事、end 的回调照样会来。
 * what：谁的日志，显示给用户看
 */
export function openLogStream(file: string, what: string, opts: { append?: boolean } = {}) {
  const stream = createWriteStream(file, { flags: opts.append ? 'a' : 'w' })
  stream.on('error', (e) => reportFault('file', e, what))
  return stream
}
