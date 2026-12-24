/**
 * 面板工具给面板外的 Agent 用的入口（ADR 0114）：/api/external/* 挂在面板自己的端口上，不另开端口。
 * 这里只放接线：登记路由、开关机时写和删 entry.json。一次调用怎么走在 ./call.ts，能列哪些工具在 ./catalog.ts
 */
import type { Hono } from 'hono'
import { onPluginsChange } from '../plugins/runtime.ts'
import { setExternalDeps, type ExternalDeps } from './deps.ts'
import { externalRoutes } from './endpoint.ts'
import { closeEntry, externalChanged, markRestarting, openEntry } from './entry-file.ts'
import { sweepOutFiles } from './out-files.ts'

export type { ExternalDeps } from './deps.ts'
export { closeEntryNow as stopExternalNow, externalChanged } from './entry-file.ts'
export { externalBusy } from './jobs.ts'

let ready: Promise<unknown> = Promise.resolve() // 模块状态：接线，installExternalEntry 时登记

/** 要登记在 installHttpGuards(root) 之前：后面的体积限制、响应头会先碰请求体，MCP 端点要自己读 */
export function installExternalEntry(root: Hono, deps: ExternalDeps): void {
  setExternalDeps(deps)
  ready = deps.ready ?? ready
  onPluginsChange(externalChanged)
  root.route('/', externalRoutes())
}

/** 插件最多等这么久：有一个卡住时也要让别的工具先能用 */
const READY_MS = 15_000

/**
 * 监听成功后调：写 entry.json、projects.json，转接程序看到就会连过来。
 * 等插件都跑起来再写：早了的话，Codex 拿到的是一份没有插件工具的清单，整个会话都不会再变
 */
export async function externalListening(port: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([ready.catch(() => {}), new Promise((r) => (timer = setTimeout(r, READY_MS)))])
  clearTimeout(timer)
  await openEntry(port)
  await sweepOutFiles()
}

/** 退出前调：删 entry.json；重启时写 restarting，转接程序看到会等面板回来。正在跑的不用取消，进程没了它们也就停了 */
export const stopExternal = (o: { restarting?: boolean } = {}): Promise<void> =>
  o.restarting ? markRestarting() : closeEntry()
