/** 英文词典的一部分，键是中文原文：远程桌面（frp）的「服务器 frps」卡片 */
export const EN_FRPS: Record<string, string> = {
  地址和登录方式: 'Address and sign-in',
  还没查: 'Not checked',
  没部署: 'Not deployed',
  查不到: 'Unreachable',
  'frps 已重启': 'frps restarted',
  'frps 已停止': 'frps stopped',
  'frps 已启动': 'frps started',
  '服务器 frps': 'Server frps',
  '{time} 查的': 'Checked at {time}',
  '登录服务器现查，不轮询': 'Checked live over SSH, never polled',
  '刷新 frps 状态': 'Refresh frps status',
  '连接端口 {port}': 'Connect port {port}',
  在监听: 'Listening',
  没在监听: 'Not listening',
  开机自启: 'Start on boot',
  已开: 'On',
  没开: 'Off',
  启动于: 'Started',
  '服务器上还没有面板装的 frps：点「部署到服务器」装上（只装服务器，本机 frpc 在「远程桌面」卡片里单独启动）':
    'The panel has not installed frps on this server yet: click "Deploy to server" (server only; start frpc on this computer from the Remote Desktop card)',
  '先在「云服务器」里填好服务器地址': 'Enter the server address under Cloud server first',
  '正在登录服务器查 frps…': 'Signing in to the server to check frps…',
  '输入服务器密码后点刷新，查看 frps 的状态': 'Enter the server password, then refresh to see frps status',
  '更新到 {version}': 'Update to {version}',
  'frps 日志（最近 {n} 行）': 'frps log (last {n} lines)',
  '停止服务器上的 frps？': 'Stop frps on the server?',
  '停了以后别的电脑连不进来，本机 frpc 也会一直重连，直到再点「启动」。':
    'Other computers cannot connect while it is stopped, and frpc here keeps reconnecting until you click Start again.',
  '有 {n} 个地域的 ECS 没查到（{regions}）：{msg}。点刷新再试':
    'ECS could not be listed in {n} regions ({regions}): {msg}. Refresh to try again',
  '服务器上 {action} frps 失败：{log}': 'Running {action} on frps failed on the server: {log}',
}
