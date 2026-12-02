/** 等你操作的到达条件、子对话请主对话代跑测试脚本（ADR 0093） */
export const EN_BUG_ARRIVAL: Record<string, string> = {
  到了的条件: 'Arrival conditions',
  判断不了: "Can't check",
  自动判断中: 'Checking automatically',
  '等插件开始判断…': 'Waiting for the plugin to start checking…',
  已成立: 'Met',
  还没成立: 'Not met yet',
  '{error}：到了手动点「完成了」': '{error}: click "Done" yourself when you get there',
  '全部成立时自动交给它，不用点完成': "When all are met it's handed over automatically, no need to click Done",
  '把你走到这里的操作录成测试脚本片段，它照着写进脚本的「预备」段':
    'Record how you get here as a test script snippet; the agent copies it into the script\'s "Prepare" phase',
  录一段给它: 'Record it for the agent',
  这个项目没有打开能判断条件的插件: "This project hasn't turned on a plugin that can check the conditions",
  '插件判断条件出错：{error}': 'The plugin failed to check the conditions: {error}',
  '没有能判断「{by}」条件的插件在运行': 'No running plugin can check "{by}" conditions',
  '子对话请你跑测试脚本，但没能开一轮来处理，请求在收件箱里':
    "A child conversation asked you to run a test script, but a new turn couldn't start; the request is in the inbox",
  '主对话替它跑了测试脚本 {scenario}：{result}': 'The main conversation ran test script {scenario} for it: {result}',
  主对话代跑: 'Run by the main conversation',
  '主对话跑完了测试脚本，但没能叫醒这个对话：发一条消息让它接着做':
    "The main conversation finished the test script but couldn't wake this conversation: send a message to continue",
  '对话不在项目里，没法判断条件': "This conversation isn't in a project, so the conditions can't be checked",
  '条件已经成立，但没能交给它：发一条消息或点「继续执行」会接着处理':
    'The conditions are met, but it couldn\'t be handed over: send a message or click "Continue"',
  '现在没有在判断条件，不能录：等它重新开始判断或手动点「完成了」':
    'Conditions aren\'t being checked right now, so recording can\'t start: wait for checking to resume or click "Done"',
  这个插件不支持录制: "This plugin doesn't support recording",
}
