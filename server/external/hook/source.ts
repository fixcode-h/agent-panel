/**
 * 钩子程序 mount/hook.mjs 的内容（ADR 0115）：外面的 Agent 改文件、跑命令前后和结束前启动它，它再去问面板。
 * 出包时嵌进 server.mjs（scripts/package.mjs 的 __MOUNT_HOOK__），从源码运行时当场用 esbuild 打成单文件
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

declare const __MOUNT_HOOK__: string | undefined
const EMBEDDED = typeof __MOUNT_HOOK__ === 'string' ? __MOUNT_HOOK__ : undefined
const BUILD = path.resolve(import.meta.dirname, '../../..', 'scripts/lib/bridge-build.mjs')

let built: Promise<string> | undefined // 模块状态：缓存，丢了重新打一遍

export function hookScript(): Promise<string> {
  if (EMBEDDED) return Promise.resolve(EMBEDDED)
  // 地址在运行时才拼：写成字面量的话出包会把 esbuild 一起打进 server.mjs
  return (built ??= import(pathToFileURL(BUILD).href).then((m) => m.buildHook()))
}
