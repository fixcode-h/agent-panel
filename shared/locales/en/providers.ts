/** 英文词典的一部分，键是中文原文：供应商和模型怎么选、花费和全局上限、一次性小活（shared/providers、shared/spend、shared/oneshot） */
export const EN_PROVIDERS: Record<string, string> = {
  供应商: 'Provider',
  '{cli} 账号': '{cli} account',
  '选的供应商已经删掉了，请重新选模型（设置 → 模型）':
    'The provider you picked has been removed. Pick a model again (Settings → Model)',
  '{provider} 的模型列表里没有「{model}」了，请重新选模型，或在供应商里把它加回来':
    '“{model}” is no longer in the model list of {provider}. Pick another model, or add it back to the provider',
  '没有能跑 {provider} 的 Agent，请在供应商里指定用哪个 Agent':
    'No agent can run {provider}. Choose which agent to use in the provider settings',
  '{cli} 用不了 {provider}（接口协议对不上），请换一个 Agent 或换一家的模型':
    '{cli} cannot use {provider} (the API protocols do not match). Use another agent or a model from another provider',
  选的模型用不了: 'The selected model cannot be used',
  '面板没有让这一轮开始：选的供应商删掉了、模型不在它的列表里，或者没有能跑它的 Agent。':
    'The panel did not start this turn: the selected provider was removed, the model is not in its list, or no agent can run it.',
  '在输入框里换一个模型再继续；是角色或工作流节点里选的，就到那里改。':
    'Pick another model in the input box and continue. If a role or workflow step chose it, change it there.',
  '这台机器上没有装 {cli}': '{cli} is not installed on this machine',
  '{provider} 要用 {cli} 跑，但它在设置里被停用了。请启用它，或在这家供应商里改用 {others}':
    '{provider} runs on {cli}, which is disabled in Settings. Enable it, or switch this provider to {others}',
  '{provider} 要用 {cli} 跑，但它在设置里被停用了，请在设置里启用它':
    '{provider} runs on {cli}, which is disabled in Settings. Enable it in Settings',
  '{provider} 要用 {cli} 跑，但这台机器上没有装。请先安装（{hint}），或在这家供应商里改用 {others}':
    '{provider} runs on {cli}, which is not installed on this machine. Install it ({hint}), or switch this provider to {others}',
  '{provider} 要用 {cli} 跑，但这台机器上没有装，请先安装：{hint}':
    '{provider} runs on {cli}, which is not installed on this machine. Install it first: {hint}',
  '「全能」要一个强模型从头做到尾，{model} 弱一些，长任务容易做偏；建议改用「协调」：由它拆开分给子对话做，做完有评审':
    'All-in-one needs a strong model to carry the work from start to finish. {model} is weaker and tends to drift on long tasks. Consider Coordinate: it splits the work into sub-conversations and reviews the result',
  '用 {cli} 跑，执行命令前不会问你，只在信任的项目里用':
    'Runs on {cli}, which does not ask before running commands. Use it only in projects you trust',
  按供应商: 'By provider',
  按模型: 'By model',
  起标题: 'Naming conversations',
  提炼项目经验: 'Extracting project lessons',
  进程清理建议: 'Process cleanup suggestions',
  工作总结: 'Work summary',
  'AI 创建': 'AI creation',
  '今天走供应商花了 {spent}，到了全局上限 {cap}，先停下。要接着跑，在「设置 → 用量统计」里调高上限，或明天再来':
    'Providers have cost {spent} today, reaching the global cap of {cap}, so work has stopped. To continue, raise the cap in Settings → Usage, or come back tomorrow',
  '这个月走供应商花了 {spent}，到了全局上限 {cap}，先停下。要接着跑，在「设置 → 用量统计」里调高上限':
    'Providers have cost {spent} this month, reaching the global cap of {cap}, so work has stopped. To continue, raise the cap in Settings → Usage',
  '今天走供应商已经花了 {spent}，全局上限是 {cap}': 'Providers have cost {spent} so far today; the global cap is {cap}',
  '这个月走供应商已经花了 {spent}，全局上限是 {cap}':
    'Providers have cost {spent} so far this month; the global cap is {cap}',
  '{why}。这是临时换过去的备用，点「换回去」用回原来的模型':
    '{why}. This is the backup it switched to for now; choose “Switch back” to use the original model',
  '这一步换成 {who} 来做，原来的会话接不上：开了新会话，按完整的要求重新做，已经改好的文件还在。':
    'This step is now handled by {who}, which cannot continue the earlier session. A new session started over from the full request; files already changed are kept.',
  '设置里的三档模型和「哪家的哪个模型」这种选法：旧版本不认识，选过的角色和对话会换成接口的第一个模型或者报模型名不对，要重新选；换备用的顺序也要重新排':
    'The three model tiers in Settings and picks like “this model from that provider”: older versions do not know them, so roles and conversations using them fall back to the first model of the API or report an unknown model, and need to be picked again. The fallback order also has to be set again',
}
