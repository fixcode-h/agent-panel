/** 对外入口从 server/index.ts 拿到的几样（ADR 0114）。单独一个文件：认项目、列工具、写 projects.json 都要，又不能反过来 import 入口 */
import type { Agent, Project } from '../../shared/schema.ts'
import type { TasksScope } from '../tasks/scope.ts'

/** 后台命令：起、停、按编译目录排队 */
export type Background = TasksScope['background']

export interface ExternalDeps {
  projects: () => Promise<Project[]>
  agents: () => Promise<Agent[]>
  version: string
  /** 插件都跑起来了：那以前接进来的调用会找不到插件的工具，所以等它再告诉转接程序「开着」 */
  ready?: Promise<unknown>
  /** 后台命令：外面的 project_build 靠它和面板对话的编译排同一个队（3 期）。没给时不列那个工具 */
  background?: Background
  /** 对话的标题：编译排在谁后面要写出来 */
  taskTitle?: (id: string) => Promise<string | undefined>
}

const NONE: ExternalDeps = { projects: async () => [], agents: async () => [], version: '' } // 模块状态：常量，加载后不改
let deps = NONE // 模块状态：接线，installExternalEntry 时登记

export const setExternalDeps = (d: ExternalDeps) => {
  deps = d
}
export const externalDeps = () => deps
