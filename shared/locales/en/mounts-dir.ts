/** 英文词典的一部分，键是中文原文：挂载到 Agent 的分类、自带技能在挂载页上的一句说明、挂载过程的报错（ADR 0113） */
export const EN_MOUNTS_DIR: Record<string, string> = {
  '每个项目都用得上的约定、流程和工具': 'Conventions, workflows and tools that help in any project',
  'UE 写代码': 'UE coding',
  'C++、Lua 和引擎的规矩，不开编辑器也有用': 'Rules for C++, Lua and the engine; useful without the editor open',
  'UE 连编辑器': 'UE editor',
  '看日志、查对象、改蓝图和资源、开关 PIE；要开着面板':
    'Read logs, inspect objects, edit Blueprints and assets, start and stop PIE; needs the panel running',
  'UE 测试与性能': 'UE testing and performance',
  'GameTest 脚本、性能抓取和分析': 'GameTest scripts, performance captures and analysis',
  'GPT 出图': 'GPT images',
  '用你登录的 ChatGPT 网页出图、改图': 'Generate and edit images with the ChatGPT website you are signed in to',
  配置表: 'Data tables',
  '按主键查行、看表结构、检查后再改': 'Look up rows by key, see table structure, and check before editing',
  自动保护: 'Automatic guards',
  '改文件前后自动做的事，不用模型记得调':
    'Runs by itself before and after file edits, so the model does not have to remember',
  'P4 自动签出': 'P4 auto checkout',
  '改 P4 里的文件之前先签出，新建的登记添加；面板没开时只做最基本的签出':
    'Checks out P4 files before they are edited and adds new ones. With the panel closed, only the basic checkout runs',
  改完自动检查: 'Check after edits',
  '改了的文件自动跑项目里对得上的检查工具，有报错就告诉 Agent 接着修':
    "Runs the project's matching check tools on edited files and tells the agent to fix any errors",
  教训提醒: 'Lesson reminders',
  '要改的文件以前踩过坑时，把那几条教训带给 Agent':
    'When a file about to be edited has caused trouble before, gives the agent those lessons',
  '你自己装的技能和加的 MCP 服务，一律默认不勾':
    'Skills you installed and MCP servers you added; never selected by default',
  '语言、回复怎么写、执行纪律，加上你自己写的全局说明':
    'Language, how to reply and working discipline, plus the global instructions you wrote',
  '格式、日志、注释，系统怎么拆、状态怎么放':
    'Formatting, logging and comments; how to split systems and where state lives',
  '命名、注释、导出宏、日志的写法': 'Naming, comments, export macros and logging',
  '放进子系统、组件还是函数库，生命周期和状态': 'Subsystem, component or function library; lifetime and state',
  '代码放哪、流程状态怎么写、数值不写死': 'Where code goes, how to write flow state, no hard-coded values',
  '跑哪些测试、怎么写、说做完之前先验证': 'Which tests to run, how to write them, and verifying before saying done',
  '先找到根因再改，三次修不对就停': 'Find the root cause before fixing; stop after three failed fixes',
  '提交、分 changelist；P4 直接签出不同步': 'Commits and changelists; in P4, check out directly without syncing',
  '文档放哪、模块说明和 Bug 记录怎么写': 'Where docs go, how to write module notes and bug records',
  '模块边界、依赖、反射宏和编译的规矩': 'Module boundaries, dependencies, reflection macros and build rules',
  动手前把需求和方案问清楚: 'Settle requirements and approach before starting',
  '面板写的那几处里有被改过的，确认后再继续':
    'Some of the places the panel wrote have been edited. Confirm before continuing',
  '没有这个分类：{id}': 'No such category: {id}',
  '「挂载到 Agent」新挂上的技能和工具：旧版本里看不到、也卸不下来，退回之前先卸下':
    'Skills and tools mounted to agents the new way: the older version cannot show or unmount them, so unmount them before going back',
}
