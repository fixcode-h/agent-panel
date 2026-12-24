/** 面板外的会话在哪个面板项目里（ADR 0114），规则见 shared/external/near.ts */
import { homedir } from 'node:os'
import { byName, nearRoot } from '../../shared/external/near.ts'
import type { Project } from '../../shared/schema.ts'
import { externalDeps } from './deps.ts'

const win = process.platform === 'win32'

/** want 是工具的 project 参数原文；写了却对不上时 many 给出能选的，不退回按目录认：那样会在另一个项目里动手 */
export async function projectAt(cwd: string, want?: string): Promise<{ project?: Project; many?: Project[] }> {
  const list = (await externalDeps().projects())
    .filter((p) => p.path?.trim())
    .map((p) => ({ id: p.id, name: p.name, root: p.path, project: p }))
  if (want?.trim()) {
    const x = byName(want, list, { win })
    return x ? { project: x.project } : list.length ? { many: list.map((p) => p.project) } : {}
  }
  const r = nearRoot(cwd, list, { win, home: homedir() })
  if ('hit' in r) return { project: r.hit.project }
  return 'many' in r ? { many: r.many.map((p) => p.project) } : {}
}
