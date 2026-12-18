/**
 * CLI 的项目信任、插件市场、CLI 自己的配置项、扩展包细项的接口契约（写法见 ./define.ts，ADR 0050；
 * 服务端 server/cli 的 /project-trust/*、/clis/:id/gallery|config|builtins|packages/*）。
 * CLI 的检测、安装、模型这些在 ./clis.ts
 */
import { z } from 'zod'
import type { GalleryPage } from '../cli/gallery.ts'
import type { InstalledPackage } from '../cli-spec.ts'
import type { ChangelogEntry } from '../package-changelog.ts'
import { endpoint, shaped } from './define.ts'

/** CLI 配置文件里一项的值 */
const ConfigValue = z.union([z.boolean(), z.number(), z.string()])
/** 设置项现在的值（没写过的不列）；文件读不出来时 error 写原因 */
const Config = z.looseObject({ values: z.record(z.string(), ConfigValue), error: z.string() })
const Switches = z.record(z.string(), z.boolean())
const PackageShape = z.looseObject({ source: z.string(), target: z.string() })

export const cliExtrasContract = {
  /** 项目里有哪些 CLI 只在信任后才读的文件（CLI id → 找到的） */
  projectTrust: endpoint({
    method: 'GET',
    path: '/project-trust/:projectId',
    res: z.record(z.string(), z.array(z.string())),
  }),
  /** 插件市场的一页；查询参数 q、sort、page、refresh=1 */
  gallery: endpoint({
    method: 'GET',
    path: '/clis/:id/gallery',
    res: shaped<GalleryPage>(z.looseObject({ items: z.array(z.looseObject({})), page: z.number(), pages: z.number() })),
  }),
  /** 已装的 npm 包在 npm 上的最新版本：包名 → 版本 */
  packagesLatest: endpoint({
    method: 'GET',
    path: '/clis/:id/packages/latest',
    res: z.record(z.string(), z.string()),
  }),
  config: endpoint({ method: 'GET', path: '/clis/:id/config', res: Config }),
  /** 改一项；value 为 null 是恢复默认（删掉这个键） */
  saveConfig: endpoint({
    method: 'PUT',
    path: '/clis/:id/config',
    body: z.object({ id: z.string(), value: ConfigValue.nullable() }),
    res: Config,
  }),
  /** 已装插件的更新说明；包没有提供时是 null。查询参数 source */
  packageChangelog: endpoint({
    method: 'GET',
    path: '/clis/:id/packages/changelog',
    res: shaped<ChangelogEntry[] | null>(z.array(z.looseObject({ version: z.string(), body: z.string() })).nullish()),
  }),
  /** 一个已装插件里各类资源（扩展、Skill……）和开关；查询参数 source */
  packageResources: endpoint({
    method: 'GET',
    path: '/clis/:id/packages/resources',
    res: z.array(z.looseObject({ type: z.string(), label: z.string(), on: z.boolean() })),
  }),
  setPackageResource: endpoint({
    method: 'PUT',
    path: '/clis/:id/packages/resources',
    body: z.object({ source: z.string(), type: z.string(), on: z.boolean() }),
    res: z.looseObject({ ok: z.boolean() }),
  }),
  /** CLI 自带扩展的开关：名字 → 开着没 */
  builtins: endpoint({ method: 'GET', path: '/clis/:id/builtins', res: Switches }),
  setBuiltin: endpoint({
    method: 'PUT',
    path: '/clis/:id/builtins',
    body: z.object({ id: z.string(), on: z.boolean() }),
    res: Switches,
  }),
  /** 项目里的插件（装在项目的配置里，只有这个项目的对话加载）；查询参数 projectId */
  projectPackages: endpoint({
    method: 'GET',
    path: '/clis/:id/packages',
    res: shaped<InstalledPackage[]>(z.array(PackageShape)),
  }),
  /** 查询参数 projectId */
  projectPackageAction: endpoint({
    method: 'POST',
    path: '/clis/:id/packages',
    body: z.object({ action: z.enum(['install', 'remove']), source: z.string() }),
    res: shaped<{ ok: boolean; output: string; packages: InstalledPackage[] }>(
      z.looseObject({ ok: z.boolean(), output: z.string(), packages: z.array(PackageShape) }),
    ),
  }),
}
