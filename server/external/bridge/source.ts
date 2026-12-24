/**
 * 转接程序 mount/bridge.mjs 的内容（ADR 0114）：两家启动的 stdio MCP 服务就是它，把调用转给面板的 /api/external/mcp。
 * 出包时嵌进 server.mjs（scripts/package.mjs 的 __MOUNT_BRIDGE__），从源码运行时当场用 esbuild 打成单文件
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

declare const __MOUNT_BRIDGE__: string | undefined
const EMBEDDED = typeof __MOUNT_BRIDGE__ === 'string' ? __MOUNT_BRIDGE__ : undefined
const BUILD = path.resolve(import.meta.dirname, '../../..', 'scripts/lib/bridge-build.mjs')

let built: Promise<string> | undefined // 模块状态：缓存，丢了重新打一遍

export function bridgeScript(): Promise<string> {
  if (EMBEDDED) return Promise.resolve(EMBEDDED)
  // 地址在运行时才拼：写成字面量的话出包会把 esbuild 一起打进 server.mjs
  return (built ??= import(pathToFileURL(BUILD).href).then((m) => m.buildBridge()))
}
