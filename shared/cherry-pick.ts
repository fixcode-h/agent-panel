import type { EngineHost } from './engine/host.ts'

/**
 * 项目设了 cherry-pick 目标时告诉对话：用户让它 cherry-pick 时搬到哪、只搬什么。
 * 只搬这个对话自己的提交 / 改动（用户 2026-10-31 定的）：两条分支本来就不一样的内容不是这次的修改，
 * 按分支差异整个搬过去会把对方分支故意没有的东西也带过去
 */
export function cherryPickPart(host: EngineHost) {
  const c = host.policy?.cherryPick
  if (!c?.targets?.length || host.task.parentTaskId) return ''
  const names = c.targets.map((t) => `「${t}」`).join('、')
  const many = c.targets.length > 1
  const what =
    c.vcs === 'git'
      ? `目标是本地分支${names}：commits 只列这个对话里你自己做的提交（先用 git log 确认），这次的改动还没提交就先单独提交`
      : `目标是 P4 工作区里的项目目录${names}：changelist 写用户要搬的那个（还没提交的 pending，default 里混着别的改动时先用 p4_split_changelists 分出来；已经 submit 的直接写编号，别的 stream 上提交的也行），面板只搬这个 changelist 自己的改动，在目标工作区建一个对应的 pending。不要 p4 submit，除非用户明确要求`
  const which = many
    ? '设了多个目标：用户说了搬到哪几个，就在 targets 里写那几个；用户没说具体哪个就不写 targets，面板按顺序搬到全部目标，每个目标分别报告；只搬成一部分时按返回里写的只重搬没成的。'
    : ''
  const scope =
    c.vcs === 'git'
      ? '面板只收这个对话自己做的提交，有不属于这次修改的提交会整次拒绝。'
      : '目标里的 pending 留给用户检查后自己提交。'
  return `## Cherry-pick
用户要求把改动 cherry-pick 过去时，必须调用 cherry_pick 工具，由面板核对后执行：${what}。${which}${scope}不要自己跑 git cherry-pick / merge / rebase，也不要跑 p4 integrate / merge / copy / populate 或改 stream 的父子关系，不要按两条分支、两条流或两个目录的差异同步，也不要复制文件过去；被拒绝时把原因告诉用户，由用户决定。返回里提醒编译产物（.luac）和源文件对不上时，一定要告诉用户。有冲突的提交也要搬过去，不跳过：资源文件（.uasset、贴图这类，以及二进制文件）面板直接用搬过去的版本覆盖目标，不解冲突；代码这类文本文件的冲突由你来解——Git 停在冲突的提交上，到工具返回的目录里把冲突解掉（两边都要的都留着，删干净冲突标记，不要自己 git add / cherry-pick），再用 resume: true 调用 cherry_pick 接着搬；P4 的冲突标记写在目标文件里（已打开在 pending 里），就地解掉；实在判断不了怎么合的，把冲突的位置和两边的内容告诉用户，由用户决定。P4 的目标目录没有 p4config.txt 不用你处理，面板会按目录认出工作区、自己建好。只有用户要求时才调用；面板认不准用户要没要求过时会自己弹卡请用户点，你不用先问一遍，也不要自己发起，也不要写进计划或建议里替用户决定；不要让用户按固定说法回复，用户说要搬就行。`
}
