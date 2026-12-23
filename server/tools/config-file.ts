/**
 * 小工具自己的配置文件（一个工具一个 JSON，放在数据目录下）：读、校验、坏了留档、改的时候排队。
 * 三个工具以前各写一份：有的坏了悄悄当空的、下次保存就把原文件盖掉，有的读改写没排队会丢一次改动。
 */
import { stat } from 'node:fs/promises'
import type { z } from 'zod'
import { t } from '../../shared/i18n.ts'
import { log } from '../log.ts'
import { archiveBrokenFile, lastBroken, onReset, readJsonDetailed, writeJsonAtomic, type BrokenJson } from '../store.ts'

export interface ToolConfig<T> {
  /** 现在的配置；给的是副本，改它不会改到存着的 */
  load: () => Promise<T>
  /** 拿现在的配置算出新的整份存下。读、算、写整个排队，同时改两处不会丢一处 */
  update: (fn: (now: T) => T) => Promise<T>
  /** 在副本上改几个字段再存；fn 的返回值不用 */
  patch: (fn: (c: T) => unknown) => Promise<T>
  /** 配置文件坏过、还没重新存过：给用户看的一句话（备份在哪）；没坏是空串 */
  notice: () => string
}

export function toolConfig<T>(o: {
  file: string
  schema: z.ZodType<T>
  /** 还没有文件、或文件坏了时用的 */
  initial: () => T
  /** 日志里的模块名 */
  scope: string
}): ToolConfig<T> {
  let loaded: Promise<T> | undefined
  let broken: BrokenJson | undefined
  let queue: Promise<unknown> = Promise.resolve()
  onReset(() => (loaded = undefined))

  async function read(): Promise<T> {
    const r = await readJsonDetailed(o.file)
    if (r.state === 'missing') {
      // 上次坏了挪走、还没重新存过就重启了面板：照样要说，不能像第一次打开一样什么都不提
      broken = await lastBroken(o.file)
      return o.initial()
    }
    let bad = r.state === 'broken' ? r.broken : undefined
    if (!bad) {
      const p = o.schema.safeParse(r.value)
      if (p.success) {
        broken = undefined
        return p.data
      }
      const size = (await stat(o.file).catch(() => undefined))?.size ?? 0
      bad = await archiveBrokenFile(o.file, p.error.message.slice(0, 500), size)
    }
    broken = bad
    log.error(o.scope, '配置文件坏了，先用空的', { file: bad.file, backup: bad.archived ? bad.backup : '没能备份' })
    return o.initial()
  }

  const current = () => {
    // 几处同时第一次读时共用一次：文件坏了只留一份档
    const p = (loaded ??= read())
    p.catch(() => {
      // 读不出来（没权限、被占着）不记住，下次再读；错误照样抛给调用方
      if (loaded === p) loaded = undefined
    })
    return p
  }

  /** 坏文件当时没挪走（被别的程序占着）：写之前再挪一次，还不行就不写，免得把唯一一份原件盖掉 */
  async function keepOriginal() {
    if (!broken || broken.archived) return
    broken = await archiveBrokenFile(o.file, broken.reason, broken.size)
    if (!broken.archived) throw new Error(notice())
  }

  const notice = () =>
    !broken
      ? ''
      : broken.archived
        ? t('配置文件坏了，已备份到 {path}。现在用的是空配置，要重新设置一遍。', { path: broken.backup })
        : t('配置文件坏了，也没能备份（可能被别的程序占着）：{path}。处理好之前改动存不进去。', { path: broken.file })

  function update(fn: (now: T) => T): Promise<T> {
    const run = async () => {
      const next = o.schema.parse(fn(structuredClone(await current())))
      await keepOriginal()
      // 里面有服务器地址、程序名单、分享链接：只给自己读
      await writeJsonAtomic(o.file, next, false, 0o600)
      loaded = Promise.resolve(next)
      broken = undefined
      return structuredClone(next)
    }
    const p = queue.then(run)
    queue = p.catch(() => {})
    return p
  }

  return {
    load: async () => structuredClone(await current()),
    update,
    patch: (fn) =>
      update((c) => {
        fn(c)
        return c
      }),
    notice,
  }
}
