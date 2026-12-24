/**
 * 上次的工具清单 mount/tools/<cli>/（ADR 0114）：面板没开时照着它列，用户打开面板以后同一个会话马上能用。
 * Codex 的清单一个会话里不会再拉，开头列不出来就一直没有。
 * 一个项目一份，没认出项目的是 base.json：每个项目开着的插件不一样
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FILE_VERSION, MOUNT_FILES, parseToolCache, type ToolCache } from '../../../shared/external/files.ts'
import { nearRoot } from '../../../shared/external/near.ts'
import { readText } from './panel.ts'

const nameOf = (root: string) =>
  root ? `${createHash('sha1').update(root).digest('hex').slice(0, 12)}.json` : MOUNT_FILES.toolsBase

const read = (file: string) => {
  const c = parseToolCache(readText(file))
  return c === 'newer' ? undefined : c
}

export function toolsCache(dir: string, cli: string) {
  const folder = path.join(dir, MOUNT_FILES.tools, cli)
  return {
    /** 这个目录该看到的那一份；没有就用不分项目的，再没有是 undefined */
    load(cwd: string): ToolCache | undefined {
      let files: string[] = []
      try {
        files = readdirSync(folder).filter((f) => f.endsWith('.json'))
      } catch {
        return undefined // 还没存过
      }
      const all = files.map((f) => read(path.join(folder, f))).filter((c): c is ToolCache => !!c)
      const near = nearRoot(
        cwd,
        all.filter((c) => c.root),
        { win: process.platform === 'win32', home: os.homedir() },
      )
      return 'hit' in near ? near.hit : all.find((c) => !c.root)
    },

    save(c: Pick<ToolCache, 'root' | 'version' | 'instructions' | 'tools'>): void {
      const file = path.join(folder, nameOf(c.root))
      const old = read(file)
      // 每次开会话都会存一遍，多半没变：不变就不动磁盘
      if (old && old.version === c.version && JSON.stringify(pick(old)) === JSON.stringify(pick(c))) return
      const tmp = `${file}.${process.pid}.tmp`
      try {
        mkdirSync(folder, { recursive: true })
        writeFileSync(tmp, JSON.stringify({ v: FILE_VERSION, at: new Date().toISOString(), ...c }))
        renameSync(tmp, file)
      } catch {
        // 存不下（磁盘满、Windows 上正被另一个转接程序读着）只影响面板没开时列不列得出来
        rmSync(tmp, { force: true })
      }
    },
  }
}

const pick = (c: Pick<ToolCache, 'instructions' | 'tools'>) => [c.instructions, c.tools]
