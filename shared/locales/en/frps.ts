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
  '服务器上还没有 frps：本机 frpc 可以先启动，会一直重连，到右边「服务器 frps」里部署好就能连上':
    'frps is not on the server yet: you can start frpc here now; it keeps reconnecting until you deploy under Server frps on the right',
  '已在「账号授权」里登录阿里云（{account}）：部署和同步时自动放行下面的端口':
    'Signed in to Alibaba Cloud under Accounts ({account}): the ports below are opened automatically on deploy and sync',
  '部署和同步时可以自动按公网 IP 找到实例并放行下面的端口；不配也行，照着规则去控制台手动加':
    'Deploy and sync can find the instance by its public IP and open the ports below; or add the rules yourself in the console',
  去账号授权登录阿里云: 'Sign in to Alibaba Cloud under Accounts',
  '推荐：登录一次，选服务器和放行都不用再填 AccessKey':
    'Recommended: sign in once and you never need an AccessKey to pick servers or open ports',
  '或者填 AccessKey（RAM 子账号）': 'Or enter an AccessKey (RAM sub-account)',
  没填服务器: 'No server',
  本机已改用服务器上的令牌: 'This computer now uses the token from the server',
  '服务器上的参数和本机不一样（{items}）：点「同步参数」把本机的写到服务器，不然本机 frpc 连不上或映射不生效':
    'The server settings differ from this computer ({items}): click Sync settings to write them to the server, otherwise frpc cannot connect or mappings do not work',
  改用服务器上的令牌: "Use the server's token",
  '令牌是本机生成、部署或同步时写到服务器的；本机的换过（换了数据目录、点过「换一个」）时，用服务器上的就不用动服务器':
    'The token is generated here and written to the server on deploy or sync; if it changed here (new data folder, or you clicked New), using the server one leaves the server untouched',
  '服务器返回的状态不完整，点刷新再查一次': 'The server returned an incomplete status; refresh to check again',
  '服务器上的 frps 配置里没有令牌：先部署到服务器':
    'The frps config on the server has no token: deploy to the server first',
}
