/**
 * 技能目录（设计稿《技能由面板推送》第 3 节，ADR 0083）：一个技能一行，写清「什么时候用」（guide，拼角色设定时给模型看）、
 * 面板什么时候把正文推给 Agent（when）和默认开不开（autoPush）。
 *
 * 以前这些散在几张表里（shared/skill-guide.ts 的 GUIDE，shared/skills/code-style.ts 的 CODE_STYLE_SKILLS），
 * 只有说明没有机器能判断的条件，弱模型不读技能正文就等于没有（2026-11-26 子对话 118 次调用没读过 lua-code-style）。
 * 现在启动时只带角色自带的技能，其余由面板按这里的条件在需要的那一刻推正文（server/hooks/situational.ts）。
 *
 * 来源用注册表接进来（SkillSource）：自带的在这里，插件带的由服务端按装着的插件生成（说明取插件清单的 skillGuide），
 * 用户在设置「Agent 工具 → 技能」里改的开关和条件是覆盖（SkillOverride，存在 config/hooks.json 的 skills）。
 * 意图类的技能（grilling、openspec）面板看不出什么时候要用，不自动推（设计稿 13.1），
 * 只靠角色自带或用户「/名字」点名。guide 是提示词，不翻译
 */
import { t } from '../i18n.ts'
import type { MountMetaInput } from '../mounts/meta.ts'
import type { SkillOverride, SkillWhen } from './schema.ts'

export { SkillOverride } from './schema.ts'

export type SkillSourceId = 'builtin' | 'plugin'

export interface SkillEntry {
  name: string
  source: SkillSourceId
  /** 插件带的：插件 id 和显示名 */
  plugin?: string
  pluginName?: string
  /** 什么时候用（一句话，给模型看） */
  guide: string
  /** 默认的触发条件 */
  when: SkillWhen[]
  /** 默认开不开自动推（意图类的不开） */
  autoPush: boolean
  /** 挂到面板外 Agent 的分类和默认（ADR 0113）；不写就是不对外 */
  mount?: Omit<MountMetaInput, 'desc' | 'requires'> & { desc: () => string }
}

/** 一个来源：自带的、插件的……加新来源只加一个 */
export interface SkillSource {
  id: SkillSourceId
  label: () => string
  entries: () => SkillEntry[]
}

const w = (kind: SkillWhen['kind'], value: string): SkillWhen => ({ kind, value })
/** 代码文件：「第一次改代码文件」推 coding-standards */
const CODE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,lua,c,cc,cpp,h,hpp,inl,cs,go,rs,java,kt,swift,rb,php}'

const core = (e: Omit<SkillEntry, 'source' | 'autoPush'> & { autoPush?: boolean }): SkillEntry => ({
  source: 'builtin',
  autoPush: e.when.length > 0,
  ...e,
})

/** 面板自带的技能（skills/ 下的目录名）。新加技能在这里加一行；默认条件按设计稿 3.3 逐个核对过 */
export const BUILTIN_SKILLS: SkillEntry[] = [
  core({
    name: 'lua-code-style',
    guide:
      '写或改 Lua 代码时：格式、日志和注释的写法，系统拆成门面 + 职责文件、会话对象、状态枚举 + 转移表、用项目共用的定时器和日志',
    mount: { category: 'ue-code', recommend: true, desc: () => t('格式、日志、注释，系统怎么拆、状态怎么放') },
    when: [w('edit', '**/*.lua'), w('message', '**/*.lua'), w('params', 'lang=lua')],
  }),
  core({
    name: 'cpp-code-style',
    guide: '写或改 C++ / UE C++ 代码时',
    mount: { category: 'ue-code', recommend: true, desc: () => t('命名、注释、导出宏、日志的写法') },
    when: [w('edit', '**/*.{h,hpp,cpp,cc,inl}'), w('message', '**/*.{h,hpp,cpp,cc,inl}'), w('params', 'lang=cpp')],
  }),
  // 结构技能（designs/Agent编码质量-问题分析与方案.md）：代码放哪、状态怎么组织。Lua 的已经并进 lua-code-style
  core({
    name: 'ue-cpp-architecture',
    guide: '写或改 UE C++ 时：东西放进子系统 / 组件 / 函数库哪种类、文件划分、GC 与生命周期、Tick、状态和注册表',
    mount: { category: 'ue-code', desc: () => t('放进子系统、组件还是函数库，生命周期和状态') },
    when: [w('edit', '**/Source/**/*.{h,hpp,cpp,inl}|**/Plugins/**/*.{h,hpp,cpp,inl}')],
  }),
  core({
    name: 'ts-architecture',
    guide:
      '写或改 TypeScript / JavaScript 时：按功能分目录、外部数据入口解析、注册表代替分支、联合类型表达状态、React 组件结构',
    when: [w('edit', '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}')],
  }),
  core({
    name: 'coding-standards',
    guide:
      '写或改代码、搭新模块时：跟随已有写法、按职责决定代码放哪（新职责新文件）、流程状态用状态字段 + 转移表、数值和配置不写死、按真实变化留扩展点、交付前自查差异',
    mount: { category: 'common', desc: () => t('代码放哪、流程状态怎么写、数值不写死') },
    when: [w('edit', CODE_GLOB)],
  }),
  core({
    name: 'project-testing',
    guide: '决定跑哪些测试、写或改测试（测试先行）、写验收结论，以及说「做完了」「修好了」「测试通过」之前',
    mount: { category: 'common', desc: () => t('跑哪些测试、怎么写、说做完之前先验证') },
    when: [
      w('edit', '**/{test,tests,__tests__,spec}/**|**/*.{test,spec}.*|**/*_test.*|**/test_*.py'),
      w('command', 'test'),
    ],
  }),
  core({
    name: 'systematic-debugging',
    guide: '遇到 Bug、测试失败或意外行为，要先找根因再改时',
    mount: { category: 'common', desc: () => t('先找到根因再改，三次修不对就停') },
    when: [w('failed', 'test'), w('phase', 'bug')],
  }),
  core({
    name: 'project-vcs',
    guide: 'P4 项目第一次改文件之前，以及提交、合并、推送、收尾清理时：分 changelist、SVN 纳管、保护已有改动',
    mount: { category: 'common', recommend: true, desc: () => t('提交、分 changelist；P4 直接签出不同步') },
    when: [w('command', 'vcs-write'), w('phase', 'finishing-edited')],
  }),
  core({
    name: 'project-documentation',
    guide: '读写项目文档、维护模块 README 和 bugs.md、确定文档根目录时；跨会话的大任务要留任务记录、交接时',
    mount: { category: 'common', recommend: true, desc: () => t('文档放哪、模块说明和 Bug 记录怎么写') },
    when: [w('edit', '**/docs/**/*.md|**/AGENTS.md|**/README.md')],
  }),
  core({
    name: 'ue-project-structure',
    guide:
      'UE 项目里确定模块边界、加依赖、碰反射宏和导出宏、准备编译或 Cook 时：引擎特有的规则；不熟的地方先看文档，再看最小的目录范围',
    mount: { category: 'ue-code', recommend: true, desc: () => t('模块边界、依赖、反射宏和编译的规矩') },
    when: [w('project', '*.uproject')],
  }),
  core({
    name: 'grilling',
    guide: '动手前需求或方案还不清楚，要澄清意图、比较方案、取得确认时；要压测设计树、逐轮追问决策时',
    mount: { category: 'common', desc: () => t('动手前把需求和方案问清楚') },
    when: [],
  }),
  core({ name: 'openspec', guide: '按 OpenSpec 流程写 proposal / specs / design / tasks 和验收归档时', when: [] }),
]

export const builtinSkillSource: SkillSource = {
  id: 'builtin',
  label: () => t('自带'),
  entries: () => BUILTIN_SKILLS,
}

/**
 * 插件带的技能：说明取插件清单的 skillGuide，条件取 skillWhen（2026-11-29 起，不写的照旧）。
 * 默认条件：插件的 MCP 工具名按约定带插件 id 前缀（ue_、blender_），调它的工具时推；只带技能的插件没有工具，
 * 只能靠角色自带、用户「/名字」点名或在设置里加条件
 */
export function pluginSkillSource(
  list: { name: string; plugin: string; pluginName: string; guide: string; when?: SkillWhen[] }[],
) {
  return {
    id: 'plugin',
    label: () => t('插件'),
    entries: () =>
      list.map((p): SkillEntry => ({
        name: p.name,
        source: 'plugin',
        plugin: p.plugin,
        pluginName: p.pluginName,
        guide: p.guide,
        // 插件清单写了 skillWhen 就按它；没写按「调了这个插件的任何工具」
        when: p.when?.length ? p.when : [w('tool', `${p.plugin.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_*`)],
        autoPush: true,
      })),
  } satisfies SkillSource
}

/** 套上用户改动之后的一行 */
export interface EffectiveSkill extends SkillEntry {
  /** 自动推开着 */
  on: boolean
  always: boolean
  /** 和默认不一样（界面写「已改，恢复默认」） */
  changed: boolean
  /** 默认的条件和开关（恢复默认、对比用） */
  defaults: { when: SkillWhen[]; on: boolean }
}

export function applyOverride(e: SkillEntry, o: SkillOverride | undefined): EffectiveSkill {
  const on = o?.on ?? e.autoPush
  const when = o?.when ?? e.when
  return {
    ...e,
    when,
    on,
    always: !!o?.always,
    changed: !!o && (o.on !== undefined || o.always !== undefined || o.when !== undefined),
    defaults: { when: e.when, on: e.autoPush },
  }
}

/**
 * 全部来源合成一张表、套上用户改动：同名的以先来的为准（自带的在前），免得插件带一个同名技能把自带的顶掉
 */
export function skillCatalog(sources: SkillSource[], overrides: Record<string, SkillOverride> = {}): EffectiveSkill[] {
  const seen = new Set<string>()
  const out: EffectiveSkill[] = []
  for (const s of sources)
    for (const e of s.entries()) {
      if (seen.has(e.name)) continue
      seen.add(e.name)
      out.push(applyOverride(e, overrides[e.name]))
    }
  return out
}

/** 自带技能的「什么时候用」（拼角色设定时用；插件的由调用方另查） */
export const builtinGuide = (name: string) => BUILTIN_SKILLS.find((s) => s.name === name)?.guide

/** 用户设成「每个对话都带」的技能名：当成所有角色的自带技能，每轮放进技能目录 */
export const alwaysSkills = (data: { skills: Record<string, SkillOverride> }) =>
  Object.entries(data.skills)
    .filter(([, o]) => o.always)
    .map(([n]) => n)
    .sort()
