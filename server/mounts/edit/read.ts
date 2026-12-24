/** 读用户的配置文件（只用 Node 自带模块，清理脚本也用） */
import { lstat, readFile, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { FileError } from './errors.ts'

const isMissing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')

/** 没有这个文件返回 undefined；不是 UTF-8 的抛错：按 UTF-8 读再写回去会把别的字全写坏。BOM 原样留着 */
export async function readRaw(file: string): Promise<string | undefined> {
  let buf: Buffer
  try {
    buf = await readFile(file)
  } catch (e) {
    if (isMissing(e)) return undefined
    throw new FileError('unreadable', (e as Error).message)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    throw new FileError('unreadable', 'not UTF-8')
  }
}

/** 真正要写的位置：软链接指着的那份；指向的文件还没有时也写到那边去 */
export async function realPlace(file: string): Promise<string> {
  try {
    return await realpath(file)
  } catch {
    const st = await lstat(file).catch(() => undefined)
    return st?.isSymbolicLink() ? path.resolve(path.dirname(file), await readlink(file)) : file
  }
}
