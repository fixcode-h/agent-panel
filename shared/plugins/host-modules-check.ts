import { t } from '../i18n.ts'
import type { BrokenFix } from './broken.ts'
import HOST_MODULES from './host-modules.json'
import REMOVED_MODULES from './host-modules-removed.json'
import type { PluginManifest } from './types.ts'

/**
 * 插件用到的开放模块，这个面板开放了没有（插件框架改进 B1）。插件仓库按面板 dev 的清单构建，用户跑的可能是更早的正式版：
 * 新开放的模块旧面板没有，以前要等运行到 import 那一行才报「面板没有开放模块」。插件构建时把用到的写进清单 hostModules，
 * 这里安装预览、启动时就核对，缺了直接拒绝并写明该升级谁。第三方包（zod）在 <端>Packages 里。
 */
type Side = 'web' | 'server'
type ModuleLists = Record<string, string[] | undefined>
const LIST = HOST_MODULES as ModuleLists
/** 以前开放过、后来去掉的模块（npm run gen:host-modules 从清单里删模块时自动记进来，不手改） */
const REMOVED = REMOVED_MODULES as ModuleLists

const has = (list: ModuleLists, side: Side, key: string) =>
  !!list[side]?.includes(key) || !!list[`${side}Packages`]?.includes(key)

export interface MissingModule {
  side: Side
  key: string
}

export function missingHostModules(m: Pick<PluginManifest, 'hostModules'>, list: ModuleLists = LIST) {
  const out: MissingModule[] = []
  for (const side of ['web', 'server'] as Side[])
    for (const key of m.hostModules?.[side] ?? []) if (!has(list, side, key)) out.push({ side, key })
  return out
}

/** 插件有没有声明要用这几个开放模块里的任何一个（只有插件用得到的面板功能按它决定露不露面，不按插件名写死） */
export const usesHostModule = (m: Pick<PluginManifest, 'hostModules'>, modules: string[]) =>
  modules.some((k) => m.hostModules?.web?.includes(k) || m.hostModules?.server?.includes(k))

/**
 * 缺模块时该升级谁、怎么说：
 * - 缺的里面有面板以前开放过、后来去掉的：插件是照那时的面板构建的，一定是插件旧。以前一律说「请先升级面板」，
 *   面板已经是最新的用户照做没用，还容易顺手把插件（连同数据）删掉；
 * - 一个都没见过：多半是插件比面板新，但也可能是没记下来的旧模块，两种都说，不硬猜。
 * 只列前几个，后面写个数。
 */
export function hostModulesProblem(
  missing: MissingModule[],
  removed: ModuleLists = REMOVED,
): { fix: Extract<BrokenFix, 'plugin' | 'unsure'>; error: string } | undefined {
  if (!missing.length) return undefined
  const gone = missing.filter((x) => has(removed, x.side, x.key))
  const listed = gone.length ? gone : missing
  const params = {
    list: listed
      .slice(0, 5)
      .map((x) => `${x.side}:${x.key}`)
      .join(t('、')),
    more: listed.length > 5 ? t(' 等 {n} 个', { n: listed.length }) : '',
  }
  return gone.length
    ? {
        fix: 'plugin',
        error: t(
          '这个版本的插件太旧：它要用的面板模块 {list}{more} 面板后来去掉了，要升级插件（不是升级面板）',
          params,
        ),
      }
    : {
        fix: 'unsure',
        error: t(
          '插件要用的面板模块 {list}{more} 这个面板没有：可能是面板太旧，要升级面板；也可能是插件太旧，要升级插件',
          params,
        ),
      }
}
