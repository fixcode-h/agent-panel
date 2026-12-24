/** 通用约定（ADR 0113）：挂载目录里的 AGENTS.md，连同用户自己的「全局说明」；勾了才在 Agent 的全局说明里写那一段 */
import { t } from '../../../shared/i18n.ts'
import { RULES_ID } from '../../../shared/mounts/items.ts'
import type { MountSource } from './source.ts'

export const rulesSource: MountSource = {
  id: 'rules',
  entries: async () => [
    {
      item: {
        id: RULES_ID,
        kind: 'rules',
        category: 'common',
        name: t('通用约定'),
        desc: t('语言、回复怎么写、执行纪律，加上你自己写的全局说明'),
        source: 'builtin',
        recommend: true,
        requires: [],
      },
    },
  ],
}
