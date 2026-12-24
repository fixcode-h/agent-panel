/** 对外入口从 server/index.ts 拿到的几样（ADR 0114）。单独一个文件：认项目、列工具、写 projects.json 都要，又不能反过来 import 入口 */
import type { Agent, Project } from '../../shared/schema.ts'

export interface ExternalDeps {
  projects: () => Promise<Project[]>
  agents: () => Promise<Agent[]>
  version: string
  /** 插件都跑起来了：那以前接进来的调用会找不到插件的工具，所以等它再告诉转接程序「开着」 */
  ready?: Promise<unknown>
}

const NONE: ExternalDeps = { projects: async () => [], agents: async () => [], version: '' } // 模块状态：常量，加载后不改
let deps = NONE // 模块状态：接线，installExternalEntry 时登记

export const setExternalDeps = (d: ExternalDeps) => {
  deps = d
}
export const externalDeps = () => deps
