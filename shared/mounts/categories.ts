import { t } from '../i18n.ts'

/**
 * 「挂载到 Agent」的分类注册表（ADR 0113）：挂载页一行一个分类，勾分类就是整组一起勾。
 * 分类只在挂载页上有，不影响两家看到的技能名和工具名；加分类只在这里加一行，条目自己写属于哪一类。
 * 没有条目的分类页面上不显示
 */
export interface MountCategory {
  id: string
  label: () => string
  desc: () => string
}

export const MOUNT_CATEGORIES: readonly MountCategory[] = [
  { id: 'common', label: () => t('常用'), desc: () => t('每个项目都用得上的约定、流程和工具') },
  { id: 'ue-code', label: () => t('UE 写代码'), desc: () => t('C++、Lua 和引擎的规矩，不开编辑器也有用') },
  {
    id: 'ue-editor',
    label: () => t('UE 连编辑器'),
    desc: () => t('看日志、查对象、改蓝图和资源、开关 PIE；要开着面板'),
  },
  { id: 'ue-test', label: () => t('UE 测试与性能'), desc: () => t('GameTest 脚本、性能抓取和分析') },
  { id: 'image', label: () => t('GPT 出图'), desc: () => t('用你登录的 ChatGPT 网页出图、改图') },
  { id: 'tables', label: () => t('配置表'), desc: () => t('按主键查行、看表结构、检查后再改') },
  { id: 'guard', label: () => t('自动保护'), desc: () => t('改文件前后自动做的事，不用模型记得调') },
  { id: 'mine', label: () => t('我的'), desc: () => t('你自己装的技能和加的 MCP 服务，一律默认不勾') },
]

export const MINE = 'mine'
const IDS = new Set(MOUNT_CATEGORIES.map((c) => c.id)) // 模块状态：常量，加载后不改
/** 插件、技能文件里写了面板不认识的分类（多半是新版本才有的）归到「我的」，不让它凭空消失 */
export const knownCategory = (id: string | undefined) => (id && IDS.has(id) ? id : MINE)
