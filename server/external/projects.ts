/** 面板外的会话在哪个面板项目里（ADR 0114），规则见 shared/external/near.ts */
import { homedir } from 'node:os'
import { byName, nearRoot } from '../../shared/external/near.ts'
import type { Project } from '../../shared/schema.ts'
import { externalDeps } from './deps.ts'

const win = process.platform === 'win32'

/** 目录都没选的项目不算 */
const rows = async () =>
  (await externalDeps().projects())
    .filter((p) => p.path?.trim())
    .map((p) => ({ id: p.id, name: p.name, root: p.path, project: p }))

/**
 * 这个目录在哪个项目里面，取最贴近的；不在里面就没有（自动保护用：在项目的上级目录里开的会话不猜是哪个项目）。
 * 同一个目录建了两个项目时取前一个：要动的文件是同一批，都不管才会漏签出
 */
export async function projectInside(cwd: string): Promise<Project | undefined> {
  const inside = (await rows()).filter((p) => {
    const r = nearRoot(cwd, [p], { win })
    return 'hit' in r && r.how === 'inside'
  })
  return inside.sort((a, b) => b.root.length - a.root.length)[0]?.project
}

/** want 是工具的 project 参数原文；写了却对不上时 many 给出能选的，不退回按目录认：那样会在另一个项目里动手 */
export async function projectAt(cwd: string, want?: string): Promise<{ project?: Project; many?: Project[] }> {
  const list = await rows()
  if (want?.trim()) {
    const x = byName(want, list, { win })
    return x ? { project: x.project } : list.length ? { many: list.map((p) => p.project) } : {}
  }
  const r = nearRoot(cwd, list, { win, home: homedir() })
  if ('hit' in r) return { project: r.hit.project }
  return 'many' in r ? { many: r.many.map((p) => p.project) } : {}
}
