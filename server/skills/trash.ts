/**
 * 技能回收站（ADR 0100）：面板要从 Agent 目录或自己的目录里拿掉一份技能时，不直接删，挪进
 * 数据目录 trash/<种类>/<日期>/<名字>/，30 天内能找回来；启动时清掉更早的
 */
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { moveDir } from '../disk/busy-retry.ts'
import { log } from '../log.ts'
import { dataPath } from '../store.ts'

export const TRASH_KEEP_DAYS = 30
export const trashRoot = () => dataPath('trash')

const day = (d = new Date()) => d.toISOString().slice(0, 10)

/** 把 dir 挪进回收站，返回挪到的位置；同一天同名的再来一份加序号 */
export async function moveToTrash(dir: string, kind: string) {
  const base = path.join(trashRoot(), kind, day())
  await mkdir(base, { recursive: true })
  let to = path.join(base, path.basename(dir))
  for (let i = 2; existsSync(to); i++) to = path.join(base, `${path.basename(dir)}-${i}`)
  try {
    await moveDir(dir, to)
  } catch {
    // 跨盘改名不了：复制过去再删
    await cp(dir, to, { recursive: true, verbatimSymlinks: true })
    await rm(dir, { recursive: true, force: true })
  }
  return to
}

/** 清掉放了超过 30 天的（按日期目录名算，名字不是日期的看修改时间） */
export async function purgeTrash(now = Date.now()) {
  const limit = now - TRASH_KEEP_DAYS * 86_400_000
  for (const kind of await readdir(trashRoot()).catch(() => [])) {
    for (const d of await readdir(path.join(trashRoot(), kind)).catch(() => [])) {
      const dir = path.join(trashRoot(), kind, d)
      const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d) : (await stat(dir).catch(() => null))?.mtimeMs
      if (t !== undefined && t < limit) {
        await rm(dir, { recursive: true, force: true }).catch((e) =>
          log.warn('skills', `清回收站失败：${(e as Error).message}`),
        )
      }
    }
  }
}
