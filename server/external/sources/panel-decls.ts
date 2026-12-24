/**
 * 面板自己的工具对外怎么声明（ADR 0114）：归哪一行权限、说明怎么写。工具原来的说明是写给面板对话的
 * （推送、授权卡、tool_<id>），外面没有那些，所以各写一份。执行在 ./panel.ts；单独一个文件，挂载页也要读，
 * 不能为此带上整套执行代码。哪个工具归哪一组在 shared/mounts/panel-groups.ts
 */
import { EXPERIENCE_SCOPE } from '../../../shared/experience.ts'
import { t } from '../../../shared/i18n.ts'
import type { ExternalDecl } from '../../plugins/sdk.ts'

const needs = ['project'] as const

export const PANEL_DECLS = {
  knowledge_lookup: {
    needs,
    perm: 'read',
    guide: {
      title: '查项目知识',
      summary: '一个入口查项目教训（以前踩过的坑）和经验（东西在哪、用什么命令）',
      useWhen: '动手改文件前传 files；要全项目搜索、试命令前传 query',
      avoidWhen: '这个会话里查过的同一批文件不用再查',
    },
  },
  knowledge_record: {
    needs,
    perm: 'write',
    ask: (a) =>
      a.kind === 'experience'
        ? t('记一条项目经验「{title}」？', { title: String(a.title) })
        : `${t('记一条项目教训「{title}」？', { title: String(a.title) })}${a.rule ? `\n${String(a.rule)}` : ''}`,
    description: `记一条项目教训（kind: lesson）或经验（kind: experience）。
教训：用户纠正了你的做法、命令报错后换了做法才成、或修的是之前改出来的问题时记；写成换个场景也能照做的规则，写清它管的文件（paths）或命令（commands）。
记下的先放进待确认：这个会话里再查就能查到，用户在面板的项目知识里点了才对所有对话生效。带 id 只能改写这个会话里自己记的那条教训。
经验：${EXPERIENCE_SCOPE}`,
    guide: {
      title: '记下项目知识',
      summary: '记一条教训（踩过的坑）或经验（位置、叫法、命令），用户确认后对所有对话生效',
      useWhen: '用户纠正了做法、命令失败后换了做法才成，或绕了很多步才找到的位置',
      avoidWhen: '一次性的经过、笔误不记；knowledge_lookup 查到已有同样的不重复记',
    },
  },
  custom_tool: {
    needs,
    // 只有 run 真的执行；别的 action 在外面不做，只回一句怎么办
    perm: (a) => (a.action === 'run' ? 'tools' : 'read'),
    ask: (a) =>
      a.action === 'run'
        ? `${t('运行自建工具「{name}」？', { name: String(a.id) })}${a.args ? `\n${JSON.stringify(a.args)}` : ''}`
        : '',
    description:
      '运行用户在面板里做好的自建工具（导表、Lua 检查、打包这类）。list 看有哪些（query 过滤）；show 看一个的参数和命令；run（id + args）运行，参数按 show 列的填。设了运行前要确认的会先弹窗问用户。新建和修改在面板里做。',
    guide: {
      title: '自建工具',
      summary: '列出、运行用户在面板里存好的项目工具和全局工具',
      useWhen: '要做导表、检查、打包这类项目里的常规操作时，先 list 看有没有现成的，有就用它，不要自己拼同样的命令',
      avoidWhen: '一次性的命令、几秒的查看命令直接用你自己的命令工具',
    },
  },
  p4_split_changelists: {
    needs,
    perm: 'write',
    description:
      'P4 工作区：把改动按文件类型分进各自的 pending changelist（[C++]、[XLSX] 表格、[Lua]、[Other] 各一个），由面板建 changelist 并挪文件，不 submit。files（这次改的文件）和 from（要拆开的 pending 编号）至少写一个。缺哪类的描述会先列出各类文件、不动任何东西。',
    guide: {
      title: '按类型分 changelist',
      summary: '把这次改的文件按类型分进几个 pending changelist，不提交',
      useWhen: 'P4 项目里改完了，要把改动放进 pending changelist 时',
      avoidWhen: '不要自己建一个混着几类文件的 changelist；别人打开的文件不要写进来',
    },
  },
  project_build: {
    needs,
    perm: 'write',
    description: `按项目设置里配好的编译步骤编译这个项目，不用开 VS。返回通没通过；没通过时带错误行和完整日志的路径。
files 写这次改的文件，面板按文件类型挑要编的步骤：只改了 Lua、表格、配置、资源时直接说不用编。
同一个目录一次只编一个，面板里的对话、别的 Agent 正在编时排在后面。多半要几分钟，会先返回编号，用 panel_job 接着等；取消那个编号就是停掉编译。`,
    guide: {
      title: '编译项目',
      summary: '不开 VS，按面板里配好的步骤编译项目，返回错误行和日志路径',
      useWhen: 'C++ 改完一批要确认编得过，又没有开着 VS 时',
      avoidWhen:
        'UE 编辑器开着时用 ue_compile（Live Coding），这里会卡在链接；VS 开着、接了 UEToVS 就在 VS 里编。改一处编一次太慢，攒一批再编',
    },
  },
} satisfies Record<string, ExternalDecl>

export type PanelToolId = keyof typeof PANEL_DECLS

export const panelDecl = (name: string): ExternalDecl | undefined =>
  Object.hasOwn(PANEL_DECLS, name) ? PANEL_DECLS[name as PanelToolId] : undefined
