/** 项目设置 →「测试步骤」页的「命令在哪跑」（ADR 0103 第 3.4 节） */
export const EN_COMMAND_RULES: Record<string, string> = {
  面板跑: 'Panel',
  前台: 'Foreground',
  '你定的：总是交给面板跑': 'Set by you: always run by the panel',
  '你定的：总是在前台跑': 'Set by you: always run in the foreground',
  '最近一次 {d}': 'last run {d}',
  '面板学到的：多数时候超过一分钟，交给面板跑（{last}）':
    'Learned: usually takes over a minute, so the panel runs it ({last})',
  '面板学到的：输出很长，交给面板跑（{last}）': 'Learned: the output is long, so the panel runs it ({last})',
  '跑得快、输出也不长：在前台跑（{last}）': 'Fast with short output: runs in the foreground ({last})',
  命令在哪跑: 'Where commands run',
  '跑得久、输出长的命令交给面板跑：不撞命令超时，只把错误、警告和结尾交给 Agent，Agent 等到跑完再往下做。编译、装依赖、整套测试面板本来就认得；别的命令按它在这个项目里实际跑的情况学，结果列在这里。你定的优先。':
    'Slow or noisy commands are run by the panel: no command timeout, and the agent only gets the errors, warnings and the tail, then continues once the command finishes. The panel already knows builds, dependency installs and full test suites; other commands are learned from how they actually run in this project and listed here. Your choice wins.',
  '还没有记录：Agent 在前台跑过命令后会出现在这里。':
    'Nothing recorded yet: commands the agent runs in the foreground will show up here.',
  '{key} 在哪跑': 'Where {key} runs',
  '删掉这条，让面板重新学': 'Remove this entry and let the panel learn again',
  '固定一条命令，例如 npm run build': 'Pin a command, e.g. npm run build',
  新规则在哪跑: 'Where the new rule runs',
  要写命令和在哪跑: 'A command and where it runs are required',
  '认不出这条命令的名字：几秒就跑完的命令（读文件、查找、git 本地操作）不用定':
    'Cannot tell which command this is: commands that finish in seconds (reading files, searching, local git) need no rule',
  要写命令: 'A command is required',
}
