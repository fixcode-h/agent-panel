/** 英文词典的一部分，键是中文原文：授权卡统一的按钮和设置 →「授权卡」（shared/grants/kinds.ts） */
export const EN_GRANTS: Record<string, string> = {
  'CLI 的权限请求': 'CLI permission requests',
  门禁放行: 'Gate overrides',
  授权卡: 'Approval cards',
  本对话不再询问: "Don't ask again in this conversation",
  '授权卡上只有「拒绝 / 允许」，这里开着的类型多一个「本对话不再询问」勾选框（默认勾上，按类型记住你上次的勾选）。勾着点允许，这个对话里同一类授权之后自动允许、不再弹卡，放行过的在输入框上方「放行规则」里看；不同类的照常问，新对话重新问。勾着点拒绝，只记住那一个询问，别的照常问。':
    "Approval cards only have Deny and Allow. For the kinds turned on here there is also a Don't ask again in this conversation checkbox (checked by default, and it remembers your last choice per kind). Allowing with it checked allows later approvals of the same kind in this conversation automatically without a card (see what was allowed under Allow rules above the input box); other kinds still ask, and a new conversation asks again. Denying with it checked only remembers that one request; everything else still asks.",
  '同一类按授权类型算：命令是这个对话里的所有命令、改文件按目录、门禁按是哪一个门禁、插件按插件自己定的类别。':
    'What counts as the same kind depends on the type: for commands it is every command in this conversation, file edits go by folder, gates by which gate, plugins by the category the plugin defines.',
  '同一类：{scope}': 'Same kind: {scope}',
  默认每次都问: 'Asks every time by default',
  '{name}：给「本对话不再询问」': "{name}: offer Don't ask again",
  '勾着点「允许」：这个对话里之后的{rule}都自动允许，不再弹卡（输入框上方「放行规则」里能看、能撤销；新对话会重新问）':
    'With this checked, Allow also allows {rule} automatically for the rest of this conversation without a card (view and revoke it under Allow rules above the input box; a new conversation asks again)',
  '勾着点「允许」：这个子对话里之后的{rule}都自动允许，不再弹卡（打开子对话，在它输入框上方的「放行规则」里能看、能撤销）':
    'With this checked, Allow also allows {rule} automatically for the rest of this sub-conversation without a card (open the sub-conversation to view and revoke it under Allow rules above its input box)',
  '只管这一次，下次照常问你': 'Only this once; you are asked again next time',
  '允许：之后的{rule}都不再问；拒绝：只记住这一个，别的照常问':
    'Allow: {rule} are no longer asked about. Deny: only this one request is remembered, everything else still asks',
  '允许：之后的{rule}都不再问': 'Allow: {rule} are no longer asked about',
  '勾着点「拒绝并记住」：只有内容一样的询问之后直接按拒绝处理，别的照常问；你再提起时 Agent 能请你改主意':
    'With this checked, Deny and remember rejects only requests with the same content from now on and everything else still asks; if you bring it up again, the agent can ask you to change your mind',
  '之后同一个询问直接按拒绝处理，不再弹卡；在「放行规则」里能改回来':
    'The same request is denied from now on without a card; you can undo this under Allow rules',
  '之后同一个询问直接按拒绝处理，不再弹卡；打开子对话，在它的「放行规则」里能改回来':
    'The same request is denied from now on without a card; open the sub-conversation to undo this under its Allow rules',
  拒绝并记住: 'Deny and remember',
  拒绝过的一个询问: 'a request you denied',
  '你拒绝了：{title}，这个对话里同一个询问之后都直接按拒绝处理':
    'You denied: {title}. The same request is denied from now on in this conversation',
  '你拒绝了：{title}，你下次发话之前同一个放行请求都直接按拒绝处理':
    'You denied: {title}. The same request is denied until your next message',
  你拒绝过的操作: 'something you denied before',
  'Agent 请求放行你拒绝过的：{what}': 'Agent asks you to allow what you denied before: {what}',
  'Agent 请求放行：{what}': 'Agent asks you to allow: {what}',
  '被「{name}」拦下的操作：\n{target}': 'Blocked by "{name}":\n{target}',
  '你在这个对话里拒绝过它，并选了「本对话不再询问」。':
    "You denied it earlier in this conversation and chose Don't ask again.",
  '允许后撤掉那条拒绝，这一次直接放行；之后再遇到会照常问你。':
    'Allowing removes that denial and lets it run this once; after that you are asked as usual.',
  '门禁 {name} 拦下的操作': 'operations blocked by the gate {name}',
  '插件操作 {name}': 'the plugin operation {name}',
  '这个对话里的所有命令（删整个项目、强制推送这类另由守卫拦）':
    'Every command in this conversation (deleting the whole project, force pushes and the like are still blocked by guards)',
  所有命令: 'all commands',
  '同一个目录（含子目录）里的文件': 'Files in the same folder (including subfolders)',
  使用工具: 'Using tools',
  同一个工具: 'The same tool',
  插件操作: 'Plugin operations',
  '插件自己定的一类（例如同一篇文档、同一种资源操作）；插件没给的每次都问':
    'A category the plugin defines (for example the same document or the same kind of asset operation); without one it always asks',
  '推送授权卡本来就只问一次，回答会记住': 'The push card already asks only once and remembers the answer',
  这个门禁拦下的所有操作: 'Everything this gate blocks',
  同一个钩子拦下的所有操作: 'Everything the same hook blocks',
  子对话收尾时的评审要求: 'The review requirement when a sub-conversation wraps up',
  全能对话开子对话: 'All-in-one conversation opening a sub-conversation',
  '这个对话里 Agent 要开的子对话（用 /impl、/review、/sub、/design 分配的不问）':
    'Sub-conversations the agent wants to open in this conversation (ones you assign with /impl, /review, /sub or /design are not asked)',
  '不勾「本对话不再询问」只放行这一次；勾着允许，之后这个对话里这个门禁都不再拦。':
    "Without Don't ask again checked this is allowed once; allowing with it checked stops this gate from blocking for the rest of this conversation.",
  '不勾「本对话不再询问」放行到你下一次发话：这之前面板不再拦它停下、也不再催它；勾着允许，之后这个对话里都不再拦、不再催。':
    "Without Don't ask again checked this holds until your next message: until then the panel neither stops it from ending nor pushes it on. Allowing with it checked makes that last for the rest of this conversation.",
  '允许只放行这一次，之后再拦下还会来问你。':
    'Allowing lets this one through only; you are asked again next time it is blocked.',
  '允许后放行到你下一次发话：这之前面板不再拦它停下、也不再催它。':
    'Allowing holds until your next message: until then the panel neither stops it from ending nor pushes it on.',
  '「{name}」拦下的操作': 'operations blocked by "{name}"',
  运行方式: 'How it runs',
  直接在父对话的目录里改: "Edit directly in the parent conversation's folder",
  '不开独立分支。要连本机正在运行的程序验证时打开（例如 UE 编辑器读的是项目目录，独立分支里的改动它看不到）':
    "No separate branch. Turn on when changes are verified against a program running on this machine (for example, the UE editor reads the project folder and can't see changes in a separate branch).",
  自带的授权: 'Built-in approvals',
  '运行这个工作流时，下面这几类操作直接允许、不弹确认卡，放行过的在输入框上方「放行规则」里看。不想自动放行的可以去掉。':
    "When this workflow runs, these kinds of operations are allowed without an approval card; see what was allowed under Allow rules above the input box. Remove any you don't want allowed automatically.",
  去掉这条授权: 'Remove this approval',
  '工作流「{name}」自带授权，自动允许（{rule}）：{title}':
    'Allowed by the built-in approval of workflow "{name}" ({rule}): {title}',
  '「{title}」验收 {round} 轮还没通过：按现状通过往下走，还是再改一轮？':
    '"{title}" has not passed review after {round} rounds: accept it as is and continue, or revise once more?',
  '「再改一轮」把这些意见交回节点改一次，改完还不过会再问你；要停下自己看，点停止。':
    'Revise once more sends this feedback back to the node for one more pass and asks you again if it still fails. To stop and look yourself, press Stop.',
  按现状通过: 'Accept as is',
  再改一轮: 'Revise once more',
  '跑这个节点（含它派出的子任务）时，下面这几类操作直接允许、不弹确认卡，放行过的在输入框上方「放行规则」里看。':
    'While this node runs (including subtasks it starts), these kinds of operations are allowed without an approval card; see what was allowed under Allow rules above the input box.',
}
