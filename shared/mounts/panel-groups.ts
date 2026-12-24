import { t } from '../i18n.ts'
import type { MountPerm, MountToolGroup } from './meta.ts'

/**
 * 面板自己对面板外的 Agent 开放的工具组和权限行（ADR 0114），形状和插件清单的 mount.tools、mount.perms 一样，
 * 挂载页、权限表、对外入口都把它当成一个叫 panel 的插件来读。工具本身登记在 server/external/sources/panel.ts。
 * 文字写成 get：切换界面语言后读到的是新的，漏翻检查也看得到
 */
export const PANEL_ID = 'panel'

export const PANEL_GROUPS: readonly MountToolGroup[] = [
  {
    id: 'knowledge',
    get label() {
      return t('查和记项目教训')
    },
    category: 'common',
    recommend: true,
    requires: [],
    get desc() {
      return t('动手前先查这个项目踩过的坑和做法；新踩的坑记下来，你确认后才对所有对话生效')
    },
    via: 'entry',
    tools: ['knowledge_lookup', 'knowledge_record'],
  },
  {
    id: 'custom',
    get label() {
      return t('自建工具')
    },
    category: 'common',
    recommend: true,
    requires: [],
    get desc() {
      return t('列出、运行你在面板里存好的自建工具；新建和修改还是在面板里做')
    },
    via: 'entry',
    tools: ['custom_tool'],
  },
  {
    id: 'p4',
    get label() {
      return t('P4 改动归类')
    },
    category: 'common',
    recommend: true,
    requires: [],
    get desc() {
      return t('把这次改的文件按类型分进几个 changelist')
    },
    via: 'entry',
    tools: ['p4_split_changelists'],
  },
  {
    id: 'build',
    get label() {
      return t('编译项目')
    },
    category: 'ue-code',
    recommend: true,
    requires: [],
    get desc() {
      return t('不开 VS，按项目设置里的编译步骤编译；和面板对话的编译排同一个队')
    },
    via: 'entry',
    tools: ['project_build'],
  },
]

export const PANEL_PERMS: readonly MountPerm[] = [
  {
    id: 'read',
    get label() {
      return t('查教训和经验、看自建工具')
    },
    desc: '',
    default: 'allow',
    groups: ['knowledge', 'custom'],
  },
  {
    id: 'write',
    get label() {
      return t('记教训、归类 P4 改动、编译项目')
    },
    get desc() {
      return t('教训先进待确认，你点了才生效')
    },
    default: 'allow',
    groups: ['knowledge', 'p4', 'build'],
  },
  {
    id: 'tools',
    get label() {
      return t('运行自建工具')
    },
    get desc() {
      return t('工具自己设了运行前要确认的，照样先问')
    },
    default: 'allow',
    groups: ['custom'],
  },
]
