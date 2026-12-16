import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 出包时由 esbuild 写入版本号；从源码运行时没有
declare const __APP_VERSION__: string | undefined
export const BUILT_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''

/**
 * 包的根目录（server.mjs 所在目录）：按 server.mjs 自己的位置算，不看当前目录，
 * 在别的目录执行 node /path/server.mjs 也能找到 dist；从源码运行时是仓库根目录。测试时可以用环境变量指定
 */
export const appDir = () =>
  process.env.AGENT_PANEL_APP_DIR ?? (BUILT_VERSION ? path.dirname(fileURLToPath(import.meta.url)) : process.cwd())

/** 是不是出好的包（或测试时指定了包目录） */
export const packaged = () => !!BUILT_VERSION || !!process.env.AGENT_PANEL_APP_DIR

export function currentVersion() {
  if (process.env.AGENT_PANEL_VERSION) return process.env.AGENT_PANEL_VERSION
  if (BUILT_VERSION) return BUILT_VERSION
  try {
    return JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')).version as string
  } catch {
    return ''
  }
}
