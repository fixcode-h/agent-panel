import { t } from '../../../shared/i18n.ts'
import { FileError } from '../edit/errors.ts'

/** 改不了一个配置文件时给用户看的整句：说清是哪个文件、先做什么 */
export function fileError(file: string, e: unknown): Error {
  if (!(e instanceof FileError)) return new Error(t('写不进 {file}：{error}', { file, error: (e as Error).message }))
  if (e.code === 'inline')
    return new Error(t('{file} 里的「{key}」是行内写法，面板接不上去：先改成 [[{key}]] 再来', { file, key: e.detail }))
  return e.code === 'unreadable'
    ? new Error(t('{file} 读不通（{detail}），面板不敢往里写：先把它修好再来', { file, detail: e.detail }))
    : new Error(t('{file} 里的「{key}」不是平常的写法，面板插不进去：先改成平常的写法再来', { file, key: e.detail }))
}

/** 和 ../apply.ts 的 CHANGED 是同一句：界面看到它就问用户要不要照做 */
export const changedError = () => new Error(t('面板写的那几处里有被改过的，确认后再继续'))

export const takenError = (file: string, name: string) =>
  new Error(t('{file} 里已经有一个「{name}」，不是面板写的，面板不覆盖它', { file, name }))

export const occupiedError = (file: string) =>
  new Error(t('{file} 那里已经有别的东西，面板不覆盖它：先挪走或改名再来', { file }))

export const busyError = (file: string) => new Error(t('{file} 一直在被别的程序改，这次没写成：过一会儿再试', { file }))
