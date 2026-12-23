import type { PluginSource } from './types.ts'

/**
 * 装着但没加载起来的插件（ADR 0059）。以前只有一句报错和「删除」，用户分不清该升级谁，一点删除连插件数据一起没了；
 * 现在带上该怎么恢复（fix）和升级要用的名字、版本、来源，设置 →「插件」的卡片按它给按钮和说明。
 *
 * fix：
 * - plugin：插件太旧（用到的面板模块后来去掉了），升级插件；
 * - panel：插件要求的插件接口比面板高，升级面板；
 * - unsure：缺的模块面板没见过，分不清是谁旧，两种都说；
 * - requires：依赖的插件没装、太旧或自己没加载起来，处理好依赖就恢复；
 * - retired：已经下线，没有新版；
 * - package：插件包本身有问题（清单读不出来、格式不对、和内置模板重名），装一份好的
 */
export type BrokenFix = 'plugin' | 'panel' | 'unsure' | 'requires' | 'retired' | 'package'

export interface BrokenPlugin {
  id: string
  /** 清单里的名字，读不出来就是 id */
  name: string
  /** 装着的版本，读不出来为空 */
  version: string
  icon: string
  error: string
  fix: BrokenFix
  /** 从哪装的；安装记录丢了为空。kind 是 dir 的一定是链接的本机目录 */
  source?: PluginSource
  /** 从 GitHub 链接包装的插件（ADR 0068）：上游仓库 owner/repo */
  wrap?: string
}

/** 换一个更新的插件包有没有用：要升级面板的、已经下线的，换了也加载不了，检查更新和一键更新都不算它们 */
export const canUpgradeBroken = (b: Pick<BrokenPlugin, 'fix'>) => b.fix !== 'panel' && b.fix !== 'retired'

/** 清单校验时知道该怎么恢复的错误（server/plugins/store.ts 的 parseManifest 抛），别的错误一律算 package */
export class PluginRejected extends Error {
  readonly fix: BrokenFix
  constructor(fix: BrokenFix, message: string) {
    super(message)
    this.fix = fix
  }
}
