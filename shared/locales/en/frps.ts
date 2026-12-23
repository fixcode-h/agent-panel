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
  '刷新 frps 状态': 'Refresh frps status',
  '连接端口 {port}': 'Connect port {port}',
  在监听: 'Listening',
  没在监听: 'Not listening',
  开机自启: 'Start on boot',
  已开: 'On',
  没开: 'Off',
  启动于: 'Started',
  '先在「云服务器」里填好服务器地址': 'Enter the server address under Cloud server first',
  '正在登录服务器查 frps…': 'Signing in to the server to check frps…',
  '输入服务器密码后点刷新，查看 frps 的状态': 'Enter the server password, then refresh to see frps status',
  '更新到 {version}': 'Update to {version}',
  '停止服务器上的 frps？': 'Stop frps on the server?',
  '停了以后别的电脑连不进来，本机 frpc 也会一直重连，直到再点「启动」。':
    'Other computers cannot connect while it is stopped, and frpc here keeps reconnecting until you click Start again.',
  '有 {n} 个地域的 ECS 没查到（{regions}）：{msg}。点刷新再试':
    'ECS could not be listed in {n} regions ({regions}): {msg}. Refresh to try again',
  '{action} frps 失败：{log}': '{action} frps failed: {log}',
  '{action} frps 没有成功，服务器上现在是 {state}：{log}':
    '{action} frps did not succeed, it is now {state} on the server: {log}',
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
  '已取消。安装脚本已经交给服务器，可能还会跑完：过一会儿点刷新看看服务器上的状态':
    'Cancelled. The install script was already handed to the server and may still finish: refresh in a moment to check',
  '服务器 {n} 秒没有回应，连接断开了：检查网络后再试':
    'The server did not respond for {n} seconds, so the connection was dropped: check the network and try again',
  '和服务器的连接断开了（{msg}）': 'The connection to the server was lost ({msg})',
  和服务器的连接断开了: 'The connection to the server was lost',
  '服务器 {n} 秒没有做完这一步，已经断开：可能是网络断了或服务器卡住了，过一会儿再试':
    'The server did not finish this step within {n} seconds, so it was disconnected: the network may be down or the server stuck, try again later',
  '上传 {n} 秒没有进展，已经断开：检查网络后再试':
    'The upload made no progress for {n} seconds, so it was disconnected: check the network and try again',
  正在下载: 'Downloading',
  '正在下载 {n}%': 'Downloading {n}%',
  '第一次启动要先下载 frpc，下好会自动连上': 'The first start downloads frpc, then connects by itself',
  '下载 frpc': 'Download frpc',
}
