/** 英文词典的一部分，键是中文原文：Agent 用命令访问面板自己的端口（面板接口守卫）、授权卡能防什么、设置和 MCP 工具里密钥的遮掩显示 */
export const EN_PANEL_ACCESS: Record<string, string> = {
  面板接口守卫: 'Panel API guard',
  'Agent 用 curl、Invoke-WebRequest、python -c 这类命令访问面板自己正在用的端口时拒绝，指到对应的面板工具；授权卡和「我不在」只能你自己在页面上点。别的端口、认不准的不拦':
    "When an agent uses a command like curl, Invoke-WebRequest or python -c to reach the port the panel itself is running on, refuse and point it to the matching panel tool. Only you can answer approval cards or turn on I'm away, on the page. Other ports and unclear cases are let through",
  '授权卡防的是误操作，不是安全隔离：Agent 用你的账号在这台电脑上跑，能做的事和你自己一样多，不放心的项目和模型不要交给它。':
    "Approval cards guard against mistakes; they are not a security sandbox. Agents run on this computer under your account and can do anything you can, so don't give them projects or models you don't trust.",
  '请重新填一遍「{name}」的密钥：现在只有末四位，对不上存着的任何一个':
    'Enter the full key for "{name}" again: only its last 4 characters are here, and they match no saved key',
  '密钥、令牌这类变量存好后只显示末四位（••••1234），不改那一行就还是原来的值。':
    'Once saved, keys and tokens show only their last 4 characters (••••1234). Leave the line as is to keep the current value.',
  '存好的令牌只显示末四位（••••1234）：不动它就还是原来的值，要换就把圆点和末四位整段换成新的。':
    'Saved tokens show only their last 4 characters (••••1234). Leave one as is to keep it; to change it, replace the dots and the 4 characters with the new value.',
  '上面写成 ••••1234 的是遮过的密钥，完整的值还在原来的配置里：改配置时这几项别动，别把圆点写进去。':
    'Values shown as ••••1234 above are masked secrets; the full values are still in the original config. Leave them alone when you edit the config, and never write the dots into it.',
}
