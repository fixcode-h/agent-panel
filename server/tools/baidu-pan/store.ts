/** 「百度网盘下载」存盘的东西：下载任务（夜里下的要熬过重启）和设置，数据目录 baidu-pan/state.json */
import path from 'node:path'
import { z } from 'zod'
import { PanJob, PanSettings } from '../../../shared/tools/baidu-pan/schema.ts'
import { log } from '../../log.ts'
import { DATA_DIR } from '../../store.ts'
import { toolConfig } from '../config-file.ts'

const Saved = z.object({
  jobs: z.array(PanJob).default([]),
  settings: PanSettings.default(PanSettings.parse({})),
})
export type PanState = z.infer<typeof Saved>

const saved = toolConfig({
  file: path.join(DATA_DIR, 'baidu-pan', 'state.json'),
  schema: Saved,
  scope: 'baidu-pan',
  initial: () => Saved.parse({}),
})
export const configNotice = saved.notice

// 模块状态：配置副本，第一次用时读，改了写回。下载中的任务直接改这一份，不经过 load 给的副本
let state: Promise<PanState> | undefined

export const panState = (): Promise<PanState> =>
  (state ??= saved.load().catch((e) => {
    // 文件一时读不了（被别的程序占着）不记住，下次再读；记住的话要重启面板才能用
    state = undefined
    throw e
  }))

/** 把内存里的整份写回去；里面有分享链接和提取码，只给自己读 */
export async function savePanState() {
  const s = await panState()
  await saved.update(() => s).catch((e: Error) => log.warn('baidu-pan', '保存下载任务失败', { error: e.message }))
}
