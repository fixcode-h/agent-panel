import type { ConfigValue } from '@shared/cli/config-settings'
import type { GallerySort } from '@shared/cli/gallery'
import { cliExtrasContract as X } from '@shared/api-contract/cli-extras'
import { call } from './api/call'

/**
 * CLI 的项目信任、插件市场、CLI 自己的配置项（ADR 0050）。单独一个文件：api.ts 到了行数上限
 */
export const cliMoreApi = {
  /** 项目里有哪些 CLI 只在信任后才读的文件（CLI id → 找到的），见 server/cli/trust-api.ts */
  projectTrust: (projectId: string) => call(X.projectTrust, { params: { projectId } }),
  /** 插件市场的一页（server/cli/gallery.ts）：没有搜索词时是热门的前 1000 个按 sort 排 */
  cliGallery: (id: string, o: { q: string; sort: GallerySort; page: number; refresh?: boolean }) =>
    call(X.gallery, {
      params: { id },
      query: { q: o.q, sort: o.sort, page: o.page, refresh: o.refresh ? 1 : undefined },
    }),
  /** 已装的 npm 包在 npm 上的最新版本：包名 → 版本 */
  cliPackagesLatest: (id: string) => call(X.packagesLatest, { params: { id } }),
  /** CLI 自己配置文件里的设置项现在的值（没写过的不列）；文件读不出来时 error 写原因 */
  cliConfig: (id: string) => call(X.config, { params: { id } }),
  /** 改一项；value 为 null 是恢复默认（删掉这个键） */
  saveCliConfig: (id: string, setting: string, value: ConfigValue | null) =>
    call(X.saveConfig, { params: { id }, body: { id: setting, value } }),
  /** 已装插件的更新说明；包没有提供时是 null */
  packageChangelog: (id: string, source: string) => call(X.packageChangelog, { params: { id }, query: { source } }),
  /** 一个已装插件里各类资源（扩展、Skill……）和开关 */
  packageResources: (id: string, source: string) => call(X.packageResources, { params: { id }, query: { source } }),
  setPackageResource: (id: string, source: string, type: string, on: boolean) =>
    call(X.setPackageResource, { params: { id }, body: { source, type, on } }),
  /** CLI 自带扩展的开关：名字 → 开着没 */
  builtins: (id: string) => call(X.builtins, { params: { id } }),
  setBuiltin: (id: string, builtin: string, on: boolean) =>
    call(X.setBuiltin, { params: { id }, body: { id: builtin, on } }),
  /** 项目里的插件（装在项目的配置里，只有这个项目的对话加载） */
  projectPackages: (id: string, projectId: string) => call(X.projectPackages, { params: { id }, query: { projectId } }),
  projectPackageAction: (id: string, projectId: string, action: 'install' | 'remove', source: string) =>
    call(X.projectPackageAction, { params: { id }, query: { projectId }, body: { action, source } }),
}
