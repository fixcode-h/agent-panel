import { t } from '../i18n.ts'

/**
 * 三个自动保护（ADR 0115）：挂在外面 Agent 的钩子上，改文件前后和结束前面板自己做的事，不靠模型记得调。
 * 这里只登记叫什么、说什么；写进配置在 server/mounts/items/guards.ts，判断在 server/external/hook/。
 * 要拿 id 的钩子程序只 import type：它打成单文件，不能把词典带进去
 */
export type GuardId = 'p4-open' | 'verify' | 'lessons'

export interface MountGuard {
  /** 条目 id 是 hook:<id>（./items.ts 的 guardItemId），也写进接入凭据的 guards（shared/external/files.ts） */
  id: GuardId
  label: () => string
  desc: () => string
  /** 第一次挂载就勾上 */
  recommend: boolean
}

export const MOUNT_GUARDS: readonly MountGuard[] = [
  {
    id: 'p4-open',
    label: () => t('P4 自动签出'),
    desc: () => t('改 P4 里的文件之前先签出，新建的登记添加；面板没开时只做最基本的签出'),
    recommend: true,
  },
  {
    id: 'verify',
    label: () => t('改完自动检查'),
    desc: () => t('改了的文件自动跑项目里对得上的检查工具，有报错就告诉 Agent 接着修'),
    recommend: true,
  },
  {
    id: 'lessons',
    label: () => t('教训提醒'),
    desc: () => t('要改的文件以前踩过坑时，把那几条教训带给 Agent'),
    recommend: true,
  },
]
