/**
 * 指向要改的那几个配置文件怎么读、怎么写（ADR 0113）。这些是用户的文件：读不通就不写，写到一半失败全部退回，
 * 先写在旁边再改名换上，权限照原来的，配置文件是软链接（dotfiles 仓库）时写到它指着的那份
 */
import { chmod, mkdir, rm, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { CLI_CONFIG_MODE } from '../../cli/config-write.ts'
import { noteOutside } from '../../cli/outside.ts'
import { retryBusy } from '../../disk/busy-retry.ts'
import { log } from '../../log.ts'
import { writeTextAtomic } from '../../store.ts'
import { readRaw, realPlace } from '../edit/read.ts'

/** 只是看一眼：没有、读不通都当空的 */
export const readOr = async (file: string) => (await readRaw(file).catch(() => undefined)) ?? ''

/** 读的时候和要写的时候不一样了：别的程序（CLI 自己）刚改过，按旧内容写会盖掉它的改动 */
export class StaleFile extends Error {
  readonly file: string
  constructor(file: string) {
    super(file)
    this.file = file
  }
}

/** 从里往外删掉面板新建的、已经空了的目录；里面还有东西就留着 */
export async function dropEmptyDirs(dirs: string[]): Promise<void> {
  for (const d of [...dirs].sort((a, b) => b.length - a.length))
    // 非空、已经没有了都算完成；删不掉一个空目录不影响任何东西
    await rmdir(d).catch(() => {})
}

/** 一次挂载或卸下里对文件的全部改动：中途失败时 rollback 按原样退回 */
export class Changes {
  /** 这次新建出来的文件和目录（目录以 / 结尾） */
  readonly created: string[] = []
  private readonly back: (() => Promise<unknown>)[] = []

  /** 建好上级目录，记下哪几层是新建的 */
  async parents(file: string): Promise<void> {
    const todo: string[] = []
    for (let d = path.posix.dirname(file); ; d = path.posix.dirname(d)) {
      if (await stat(d).catch(() => undefined)) break
      todo.unshift(d)
      if (path.posix.dirname(d) === d) break
    }
    if (!todo.length) return
    await mkdir(todo.at(-1)!, { recursive: true })
    this.created.push(...todo.map((d) => `${d}/`))
    this.back.push(() => dropEmptyDirs(todo))
  }

  /** 把文件从 before 换成 after；after 为 undefined 是删掉它 */
  async text(file: string, before: string | undefined, after: string | undefined): Promise<void> {
    if (before === after) return
    if ((await readRaw(file)) !== before) throw new StaleFile(file)
    await noteOutside(file)
    const real = await realPlace(file)
    const mode = before === undefined ? CLI_CONFIG_MODE : (await stat(real)).mode & 0o777
    const put = async (text: string) => {
      await writeTextAtomic(real, text, mode)
      // 新建临时文件时的权限会被 umask 去掉几位，补回原来的；Windows 没有这套权限位
      if (process.platform !== 'win32') await chmod(real, mode)
    }
    const drop = () => retryBusy(() => rm(real, { force: true }))
    if (after === undefined) {
      await drop()
      this.back.push(() => put(before!))
      return
    }
    if (before === undefined) await this.parents(file)
    await put(after)
    if (before === undefined) this.created.push(file)
    this.back.push(before === undefined ? drop : () => put(before))
  }

  /** 做一件能退回的事（链接）：back 在后面失败时调 */
  async step(file: string, run: () => Promise<void>, back: () => Promise<unknown>): Promise<void> {
    await noteOutside(file)
    await run()
    this.back.push(back)
  }

  async rollback(): Promise<void> {
    for (const fn of this.back.reverse())
      // 退回失败时继续退别的：能退几处是几处，抛给用户的是当初失败的原因
      await fn().catch((e) => log.warn('mounts', '没写成，退回时也失败了', { error: (e as Error).message }))
  }
}
