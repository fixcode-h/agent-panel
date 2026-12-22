/** 「百度网盘下载」存盘的东西：下载任务（夜里下的要熬过重启）和设置，数据目录 baidu-pan/state.json */
import path from 'node:path'
import { z } from 'zod'
import { PanJob, PanSettings } from '../../../shared/tools/baidu-pan/schema.ts'
import { log } from '../../log.ts'
import { DATA_DIR, readJson, writeJsonAtomic } from '../../store.ts'

const FILE = path.join(DATA_DIR, 'baidu-pan', 'state.json')
const Saved = z.object({
  jobs: z.array(PanJob).default([]),
  settings: PanSettings.default(PanSettings.parse({})),
})
export type PanState = z.infer<typeof Saved>

// 模块状态：配置副本，第一次用时读，改了写回
let state: Promise<PanState> | undefined
// 模块状态：排队，写盘一个接一个
let writing: Promise<unknown> = Promise.resolve()

export function panState(): Promise<PanState> {
  state ??= readJson(FILE).then((raw) => {
    const p = Saved.safeParse(raw ?? {})
    if (p.success) return p.data
    log.warn('baidu-pan', '下载任务文件读不了，从空的开始', { error: p.error.message.slice(0, 300) })
    return Saved.parse({})
  })
  return state
}

/** 把内存里的整份写回去；里面有分享链接和提取码，只给自己读 */
export async function savePanState() {
  const s = await panState()
  writing = writing
    .then(() => writeJsonAtomic(FILE, s, false, 0o600))
    .catch((e: Error) => log.warn('baidu-pan', '保存下载任务失败', { error: e.message }))
  await writing
}
