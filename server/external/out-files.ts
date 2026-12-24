/** 面板外的会话产出的文件：截短的结果全文、截帧。放在 mount/files/<会话 id>/，7 天没动的启动时清（ADR 0114） */
import { mkdirSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { MOUNT_FILES } from '../../shared/external/files.ts'
import { saveHandoffFile } from '../exec/handoff-file.ts'
import { log } from '../log.ts'
import { mountRoot } from '../mounts/dir/paths.ts'

const KEEP_MS = 7 * 24 * 3600_000

const filesRoot = () => path.join(mountRoot(), MOUNT_FILES.files)

/** 给这个会话放产出的目录，已经建好 */
export function outDirOf(sessionId: string): string {
  const dir = path.join(filesRoot(), sessionId)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 截短前把全文存成文件，返回路径 */
export const saveOut = (sessionId: string) => (name: string, text: string) =>
  saveHandoffFile(sessionId, { id: name, title: name }, text, filesRoot())

/** 目录和里面的文件最近一次动是什么时候 */
async function lastTouched(dir: string): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[])
  const times = await Promise.all(
    [dir, ...names.map((n) => path.join(dir, n))].map((f) =>
      stat(f).then(
        (s) => s.mtimeMs,
        () => 0,
      ),
    ),
  )
  return Math.max(...times)
}

export async function sweepOutFiles(now = Date.now()): Promise<void> {
  for (const name of await readdir(filesRoot()).catch(() => [] as string[])) {
    const dir = path.join(filesRoot(), name)
    if (now - (await lastTouched(dir)) < KEEP_MS) continue
    await rm(dir, { recursive: true, force: true }).catch((e) =>
      log.warn('external', '旧的产出目录没能删掉', { dir, error: (e as Error).message }),
    )
  }
}
