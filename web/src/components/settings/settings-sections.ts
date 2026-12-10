import {
  ArrowUpCircle,
  SlidersHorizontal,
  Cpu,
  Settings2,
  Palette,
  Sparkles,
  type LucideIcon,
  Layers,
  HardDrive,
  KeyRound,
  Rocket,
  Type,
  Network,
  ShieldCheck,
  ShieldQuestion,
  Webhook,
  GraduationCap,
  Gauge,
  Keyboard,
  Brain,
  Mic,
  UserRound,
  Workflow,
  BookOpen,
  Hammer,
  Component,
  Puzzle,
  Heading,
  BellRing,
  Plug,
  RotateCcw,
  Wrench,
  Zap,
  NotebookPen,
} from 'lucide-react'
import type { CliDefinition } from '@shared/clis'
import type { PageId } from '@/lib/data'
import { t } from '@shared/i18n'
import * as pp from '@/plugins/PluginParamsNav'

/** 设置弹窗左栏的一页（从 pages/SettingsPage.tsx 挪出：左栏、二级列表和搜索都按它走） */
export interface Section {
  id: string
  label: string
  icon?: LucideIcon
  cli?: CliDefinition
  /** 左栏里的分组（CLI 二级列表里的页不用） */
  group?: string
  /** 旧名或常用叫法（中文原文）：设置搜索按它也能命中这一页，改名后搜旧名不落空 */
  aliases?: string[]
  /**
   * 列在设置左栏、点开是整页编辑器的配置页（角色、工作流、Skills、小工具）：关掉设置、打开这一页。
   * 2026-12-10 用户定把这几页从图标栏收进设置；它们要整屏的列表 + 编辑区（工作流还有流程图画布），放不进设置弹窗
   */
  page?: PageId
}

// 左栏按分组列出，组内顺序就是这里的顺序。
// 2026-11-15 重新分组（用户觉得名称和分类不合理）：外观三页单独成组，记忆、经验、教训归到「记忆与经验」；
// 改过名的页把旧名写进 aliases，搜旧名照样能找到这一页
export const sectionsFor = (clis: CliDefinition[], plugins: Section[], mcp: Section[] = []): Section[] => [
  { id: 'general', label: t('常规'), icon: Settings2, group: t('通用') },
  { id: 'shortcuts', label: t('快捷键'), icon: Keyboard, group: t('通用') },
  // 语音输入和朗读共用识别库，合成一页（2026-12-10）；旧 id read-aloud 由 MERGED_SECTIONS 落到这里
  { id: 'speech', label: t('语音'), icon: Mic, group: t('通用'), aliases: ['语音输入', '语音朗读', '朗读'] },
  // 工作总结（日报 / 周报）的写法和操作偏好，存 settings.summary（ADR 0101）
  { id: 'summary', label: t('工作总结'), icon: NotebookPen, group: t('通用'), aliases: ['日报', '周报', '报告'] },
  { id: 'fonts', label: t('主题与字体'), icon: Type, group: t('外观'), aliases: ['外观', '配色'] },
  { id: 'markdown', label: t('正文排版'), icon: Heading, group: t('外观'), aliases: ['Markdown 样式', 'Markdown'] },
  { id: 'components', label: t('控件样式'), icon: Component, group: t('外观'), aliases: ['组件'] },
  // 动效档位、速度、逐项开关（ADR 0097）
  { id: 'motion', label: t('动效'), icon: Zap, group: t('外观'), aliases: ['动画', '减少动态效果', '过渡'] },
  // 本机记住的界面状态（lib/prefs 登记的族）：按项重置
  { id: 'ui-state', label: t('界面状态'), icon: RotateCcw, group: t('外观'), aliases: ['记住的界面状态', '重置布局'] },
  { id: 'models', label: t('默认 Agent'), icon: Cpu, group: t('Agent 与 AI') },
  // 以前在图标栏的配置页（2026-12-10 收进设置）：点开关掉设置、打开整页
  { id: 'agents', label: t('角色'), icon: UserRound, group: t('Agent 与 AI'), page: 'agents' },
  { id: 'workflows', label: t('工作流'), icon: Workflow, group: t('Agent 与 AI'), page: 'workflows' },
  {
    id: 'library',
    label: 'Skills',
    icon: BookOpen,
    group: t('Agent 与 AI'),
    page: 'library',
    aliases: ['技能', '技能库'],
  },
  // 部署和 API 也是 CLI 的事（写全局说明、放技能；各 CLI 用哪个 API），放在 CLI 二级列表里默认 CLI 下面
  { id: 'deploy', label: t('说明与技能'), icon: Rocket, aliases: ['部署', '全局说明'] },
  { id: 'apis', label: t('API 配置'), icon: KeyRound },
  ...clis.map((c) => ({ id: `cli:${c.id}`, label: c.name, cli: c })),
  // 面板自己的 AI 功能（AI 创建角色 / 工作流、AI 补全模型、AI 处理装环境等）用哪个 Agent
  { id: 'assist', label: t('AI 辅助'), icon: Sparkles, group: t('Agent 与 AI'), aliases: ['AI 创建'] },
  { id: 'hooks', label: t('钩子'), icon: Webhook, group: t('Agent 与 AI') },
  // 所有授权卡按类型给不给「本对话不再询问」（shared/grants/kinds.ts）
  {
    id: 'grants',
    label: t('授权卡'),
    icon: ShieldQuestion,
    group: t('Agent 与 AI'),
    aliases: ['本对话不再询问', '一直允许', '放行'],
  },
  // 面板和插件给 Agent 的 MCP 能力：左栏一项，二级列表里是各来源（web/src/components/settings/mcp/McpNav.tsx）
  { id: 'mcp', label: 'MCP', icon: Plug, group: t('Agent 与 AI') },
  ...mcp,
  // 面板替 Agent 管的技能和工具调用（ADR 0083、0084）：页签在 agent-tools/AgentToolsSection.tsx 的注册表里
  {
    id: 'agent-tools',
    label: t('Agent 工具'),
    icon: Wrench,
    group: t('Agent 与 AI'),
    aliases: ['技能', '技能推送', '调用记录', '工具路由'],
  },
  { id: 'chat-memory', label: t('关于我'), icon: Brain, group: t('记忆与经验'), aliases: ['关于我与记忆', '记忆'] },
  // 「知识」：教训、经验两个页签（KnowledgeSettingsSection），和项目设置的「知识」同一个页签条
  {
    id: 'knowledge',
    label: t('知识'),
    icon: GraduationCap,
    group: t('记忆与经验'),
    aliases: ['经验', '教训', '全局教训', '经验与教训'],
  },
  // 分类和标签都是给项目归类用的，合成一页（2026-12-10）；旧 id tags 由 MERGED_SECTIONS 落到这里
  { id: 'categories', label: t('分类与标签'), icon: Layers, group: t('项目'), aliases: ['项目分类', '标签'] },
  { id: 'styles', label: t('风格库'), icon: Palette, group: t('生图') },
  { id: 'network', label: t('网络与代理'), icon: Network, group: t('连接') },
  // 外部 CLI 的授权（GitHub CLI 等），以后加新的授权工具只加定义
  { id: 'integrations', label: t('账号授权'), icon: ShieldCheck, group: t('连接'), aliases: ['授权'] },
  { id: 'notify-channels', label: t('通知渠道'), icon: BellRing, group: t('连接') },
  { id: 'tools', label: t('小工具'), icon: Hammer, group: t('连接'), page: 'tools', aliases: ['GitHub 加速下载'] },
  { id: 'plugins', label: t('插件'), icon: Puzzle, group: t('扩展') },
  // 开着的插件各占一页，和 Agent 一样左栏一项、二级列表分开展示（PluginParamsNav.tsx）
  { id: pp.PLUGIN_PARAMS, label: t('插件参数'), icon: SlidersHorizontal, group: t('扩展') },
  ...plugins,
  { id: 'data', label: t('数据'), icon: HardDrive, group: t('系统') },
  { id: 'usage', label: t('用量统计'), icon: Gauge, group: t('系统') },
  { id: 'update', label: t('版本更新'), icon: ArrowUpCircle, group: t('系统') },
]

/**
 * 合进「知识」的旧节 id（2026-11-30）：openSettings('experience') 这类旧入口照样能打开，并选中对应页签。
 * 节的值就是页签：'knowledge' 是教训页签，'experience' 是经验页签
 */
export const KNOWLEDGE_SECTIONS: Record<string, string> = {
  'global-lessons': 'knowledge',
  experience: 'knowledge',
}
/** 设置搜索命中「知识」里的设置项时要打开的节：能搜到的设置项（开关、数值）都在经验页签里，全局教训的条目不进索引 */
export const ROW_SECTION: Record<string, string> = { knowledge: 'experience' }
/** 合进别的页的旧节 id（2026-12-10）：openSettings('read-aloud') 这类旧入口打开合并后的那一页 */
export const MERGED_SECTIONS: Record<string, string> = { 'read-aloud': 'speech', tags: 'categories' }
/** 节 id 落到左栏哪一项 */
export const sectionOf = (id: string) => KNOWLEDGE_SECTIONS[id] ?? MERGED_SECTIONS[id] ?? id

/** CLI 相关的几页（默认 Agent、部署、API 和各个 CLI）：左栏合成一项「Agent」，右边多一列二级列表 */
export const cliPage = (s: Section) => s.id === 'models' || s.id === 'deploy' || s.id === 'apis' || !!s.cli
