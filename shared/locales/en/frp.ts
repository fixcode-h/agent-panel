/** 英文词典的一部分，键是中文原文：小工具「远程桌面（frp）」 */
export const EN_FRP: Record<string, string> = {
  阿里云安全组: 'Alibaba Cloud security group',
  '填了 AccessKey，部署和同步时自动按公网 IP 找到实例并放行下面的端口；不填就照着规则去控制台手动加':
    'With an AccessKey, deploy and sync find the instance by its public IP and open the ports below. Without one, add the rules in the console yourself.',
  'AccessKey ID': 'AccessKey ID',
  'AccessKey Secret': 'AccessKey Secret',
  '建议用只有 ECS 安全组权限的 RAM 子账号。Secret 加密存在本机，不进备份、不回到网页':
    'Use a RAM user that only has ECS security group permissions. The secret is encrypted on this computer, never backed up and never sent back to the page.',
  远程桌面的访问来源: 'Allowed source for Remote Desktop',
  '0.0.0.0/0 是任何地址；知道对方的公网 IP 就填 IP/32，更安全':
    "0.0.0.0/0 allows any address. If you know the other computer's public IP, enter IP/32 for better security.",
  '实例 {id}（{region}）': 'Instance {id} ({region})',
  '安全组 {id}': 'Security group {id}',
  要放行的入方向规则: 'Inbound rules to allow',
  端口: 'Port',
  授权对象: 'Source',
  '已放行：新加 {added} 条，原来就有 {existed} 条': 'Allowed: {added} rules added, {existed} already there',
  复制规则: 'Copy rules',
  '先填 AccessKey ID、Secret 和服务器公网 IP': "Fill in the AccessKey ID, secret and the server's public IP first",
  现在放行: 'Allow now',
  检查本机远程桌面: 'Check Remote Desktop on this computer',
  连通测试: 'Connection test',
  '这台电脑不是 Windows：远程桌面检查只在 Windows 上能做，映射别的端口照常可用':
    'This computer is not running Windows: the Remote Desktop check only works on Windows. Other port mappings still work.',
  程序包: 'Packages',
  'frp {version}，校验 SHA256 后才用': 'frp {version}, used only after the SHA256 check passes',
  先下载: 'Download now',
  部署或启动时自动下载: 'Downloaded automatically on deploy or start',
  'frpc 日志（最近 {n} 行）': 'frpc log (last {n} lines)',
  '改了服务器那边的参数（端口、TLS、令牌）要点「同步参数」才生效':
    'Server-side changes (ports, TLS, token) take effect after you click "Sync settings"',
  'frpc 连接端口': 'frpc connection port',
  '本机 frpc 连云服务器用的端口，安全组要对所有地址放行':
    'The port frpc on this computer uses to reach the server. The security group must allow it from any address.',
  映射端口段开始: 'Mapped port range start',
  映射端口段结束: 'Mapped port range end',
  '服务器只放行这一段端口：令牌泄露了别人也开不出别的端口':
    'The server only allows this range, so a leaked token cannot open other ports',
  '强制 TLS 加密': 'Require TLS encryption',
  连接令牌: 'Connection token',
  '末 4 位 {tail}': 'ends in {tail}',
  部署时自动生成: 'Generated on deploy',
  '换一个令牌：旧令牌马上作废，要再同步参数服务器才认新的':
    'Generate a new token: the old one stops working at once, and the server accepts the new one after you sync settings',
  换一个: 'Regenerate',
  端口映射: 'Port mappings',
  '云服务器的端口 → 本机端口；改映射不用同步，frpc 重连就生效':
    'Server port → local port. Mapping changes need no sync; they apply when frpc reconnects.',
  服务器端口: 'Server port',
  本机地址: 'Local address',
  本机端口: 'Local port',
  启用这条映射: 'Enable this mapping',
  '本机地址：127.0.0.1 是这台电脑，也可以填局域网里别的机器':
    'Local address: 127.0.0.1 is this computer; you can also enter another machine on the LAN',
  删掉这条映射: 'Delete this mapping',
  '还没有映射。加一条远程桌面：本机端口 3389。': 'No mappings yet. Add one for Remote Desktop: local port 3389.',
  '密码加密存在本机数据目录（不进备份、不回到网页），以后部署、同步不用再输':
    "The password is encrypted in this computer's data folder (never backed up or sent back to the page), so deploy and sync won't ask again",
  '部署时在服务器装一把面板专用密钥，之后用密钥登录，不再保存密码':
    'Deploy installs a panel-only key on the server; later logins use the key and no password is kept',
  '什么都不存，每次部署、同步、测试都输一次密码':
    'Nothing is stored; enter the password every time you deploy, sync or test',
  '已保存，输入新的替换': 'Saved; type a new one to replace it',
  '已装面板密钥，不用输密码': 'Panel key installed; no password needed',
  '服务器 SSH 密码': 'Server SSH password',
  云服务器: 'Cloud server',
  '已部署 frps {version}（{os} {arch}）': 'frps {version} deployed ({os} {arch})',
  云服务器类型: 'Server type',
  阿里云: 'Alibaba Cloud',
  '其他 Linux 服务器': 'Other Linux server',
  '公网 IP 或域名': 'Public IP or domain',
  'SSH 端口': 'SSH port',
  用户名: 'User name',
  以后怎么登录: 'How to log in later',
  记住密码: 'Remember password',
  换成面板密钥: 'Switch to a panel key',
  每次输入: 'Ask every time',
  清除已存密码: 'Clear saved password',
  '从服务器的 authorized_keys 里删掉面板密钥，本机也删掉':
    "Remove the panel key from the server's authorized_keys and from this computer",
  撤销面板密钥: 'Revoke panel key',
  '服务器指纹 {fp}': 'Server fingerprint {fp}',
  '服务器重装过系统时用：忘掉旧指纹，下次登录记新的':
    'Use this after reinstalling the server: forget the old fingerprint and record the new one at the next login',
  信任新指纹: 'Trust new fingerprint',
  '登录成功：{os} {arch}，{who}，{frps}': 'Logged in: {os} {arch}, {who}, {frps}',
  'root 用户': 'root user',
  '普通用户（改配置要 sudo）': 'regular user (sudo needed for changes)',
  '已装 frps {v}': 'frps {v} installed',
  '还没装 frps': 'frps not installed yet',
  测试登录: 'Test login',
  同步参数: 'Sync settings',
  重新部署: 'Redeploy',
  部署到服务器: 'Deploy to server',
  '要登录服务器，请先输入密码': 'Enter the password to log in to the server',
  下载程序包: 'Download packages',
  没有完成: 'Not finished',
  没有运行: 'Not running',
  正在连接: 'Connecting',
  出错了: 'Error',
  '还没部署到云服务器：先在下面填好服务器，点「部署」': 'Not deployed yet: fill in the server below and click "Deploy"',
  远程桌面: 'Remote Desktop',
  重连: 'Reconnect',
  启动: 'Start',
  '别的电脑在「远程桌面连接」里填': 'On the other computer, enter this in Remote Desktop Connection',
  '下载 .rdp 文件（双击就连）': 'Download .rdp file (double-click to connect)',
  '用这台电脑的 Windows 账号和密码登录。面板退出后远程桌面也会断开。':
    "Log in with this computer's Windows account and password. Remote Desktop disconnects when the panel exits.",
  面板打开时自动连接: 'Connect automatically when the panel opens',
  '不做开机自启：frpc 跟着面板走，面板退出就停': 'No start-at-boot: frpc runs with the panel and stops when it exits',
  同步前对比: 'Compare before syncing',
  '正在读服务器上的配置…': "Reading the server's configuration…",
  '服务器上读不到 frps 配置，同步会按本机参数重新写一份':
    "Couldn't read the frps configuration on the server; syncing will write a new one from these settings",
  服务器上: 'On server',
  同步后: 'After sync',
  '安全组还要放行：\n{rules}': 'The security group must also allow:\n{rules}',
  '参数没有变化，同步只会重启服务器上的 frps': 'Nothing changed; syncing only restarts frps on the server',
  上传新版本并同步: 'Upload new version and sync',
  同步: 'Sync',
  '有未保存的修改：保存后，参数要「同步参数」才到服务器，映射重连后生效':
    'Unsaved changes: after saving, server settings need "Sync settings"; mappings apply on reconnect',
  '远程桌面（frp）': 'Remote Desktop (frp)',
  '经自己的云服务器，让别的电脑用远程桌面连进这台电脑':
    'Let other computers connect to this one over Remote Desktop through your own cloud server',
  '还没填云服务器的公网 IP': "The server's public IP is not filled in",
  端口段的开始不能大于结束: "The range start can't be greater than the end",
  '端口段最多 1000 个端口': 'The port range can have at most 1000 ports',
  'frpc 连接端口不能落在映射端口段里': "The frpc connection port can't be inside the mapped port range",
  '服务器端口要在 {start}–{end} 之间': 'Server port must be between {start} and {end}',
  '服务器端口 {port} 和别的映射重复': 'Server port {port} is used by another mapping',
  可映射的端口段: 'Mappable port range',
  '强制 TLS': 'Require TLS',
  'frps 版本': 'frps version',
  'frpc 连接': 'frpc connection',
  远程桌面等映射: 'Remote Desktop and other mappings',
  'UDP 映射': 'UDP mappings',
  '入方向 · {proto} {ports}（{purpose}）· 授权对象 {cidr}': 'Inbound · {proto} {ports} ({purpose}) · source {cidr}',
  'frp 令牌和服务器上的不一致：点「同步参数」把本机的令牌写到服务器。{log}':
    "The frp token doesn't match the server's: click \"Sync settings\" to write this computer's token to the server. {log}",
  '服务器端口不能用（被占用或不在允许的端口段里）：改映射端口，或「同步参数」更新端口段。{log}':
    "The server port can't be used (taken, or outside the allowed range): change the mapping port, or sync settings to update the range. {log}",
  '已经连上服务器的 {port} 端口，但对方马上断开了：这个端口可能被别的程序（例如以前装的 frp）占着，在服务器上执行 sudo ss -ltnp | grep :{port} 看看。{log}':
    'Connected to port {port} on the server but it closed right away: another program (such as an older frp) may be using it. Run sudo ss -ltnp | grep :{port} on the server to check. {log}',
  '服务器的 {port} 端口没有程序在监听：frps 没在运行，点「连通测试」看原因，或重新部署。{log}':
    "Nothing is listening on port {port} on the server: frps isn't running. Run the connection test to see why, or redeploy. {log}",
  '连不上服务器的 {port} 端口：多半是阿里云安全组没放行 TCP {port}。{log}':
    "Can't reach port {port} on the server: most likely the Alibaba Cloud security group doesn't allow TCP {port}. {log}",
  '阿里云 AccessKey 不对（{code}）：检查 AccessKey ID 和 Secret':
    'Invalid Alibaba Cloud AccessKey ({code}): check the AccessKey ID and secret',
  '阿里云子账号没有 {action} 权限（{code}）：按页面上给的策略给它授权':
    'The Alibaba Cloud RAM user lacks permission for {action} ({code}): grant it the policy shown on the page',
  '阿里云接口 {action} 出错：{code} {msg}': 'Alibaba Cloud API {action} failed: {code} {msg}',
  '还没填阿里云 AccessKey ID 和 Secret': 'The Alibaba Cloud AccessKey ID and secret are not filled in',
  '自动放行要用服务器的公网 IP 找实例：「公网 IP 或域名」请填 IP':
    'Automatic rules find the instance by public IP: enter an IP in "Public IP or domain"',
  '这个 AccessKey 名下找不到公网 IP 是 {ip} 的 ECS 实例':
    'No ECS instance with public IP {ip} was found under this AccessKey',
  '实例 {id} 没有安全组': 'Instance {id} has no security group',
  本机远程桌面在听: 'Remote Desktop is listening on this computer',
  'SSH 登录服务器，frps 在运行': 'Log in over SSH; frps is running',
  '从本机连服务器 frpc 端口 {port}': "Reach the server's frpc port {port} from here",
  '本机 frpc 登录 frps': 'frpc on this computer logs in to frps',
  '经公网端口 {port} 打到本机远程桌面': "Reach this computer's Remote Desktop through public port {port}",
  '还没部署 frps 到服务器': 'frps is not deployed to the server yet',
  没有远程桌面映射: 'No Remote Desktop mapping',
  '本机远程桌面没开：看下面的「本机远程桌面检查」，在系统设置里打开远程桌面':
    'Remote Desktop is off on this computer: see the Remote Desktop check below and turn it on in system settings',
  已连上: 'Connected',
  'frpc 没在运行：点「启动」': 'frpc isn\'t running: click "Start"',
  '{ms} 毫秒，远程桌面有回应': '{ms} ms, Remote Desktop responded',
  '端口通了，但回的不是远程桌面': "The port is open, but the reply isn't from Remote Desktop",
  '公网端口 {port} 超时：阿里云安全组要放行 TCP {port}（授权对象要包含本机的公网 IP 才能在这里测通）':
    "Public port {port} timed out: the Alibaba Cloud security group must allow TCP {port} (the source must include this computer's public IP for this test to pass)",
  '连上了但被断开：frpc 连不上本机远程桌面，或者映射没开好，看上面的映射状态':
    "Connected but then dropped: frpc can't reach Remote Desktop here, or the mapping isn't set up; check the mapping status above",
  '没保存密码，跳过（要测这一段请输入密码）': 'No saved password, skipped (enter the password to test this step)',
  'frps 在运行': 'frps is running',
  'frps 没在运行（{state}）': "frps isn't running ({state})",
  '点「同步参数」重新装一遍，或在服务器上看 journalctl -u {svc}':
    'Click "Sync settings" to reinstall, or check journalctl -u {svc} on the server',
  '服务器自己在听、外面连不进去：是阿里云安全组没放行 TCP {port}。填了 AccessKey 可以点「自动放行」，或在控制台「安全组 → 入方向」手动添加。':
    'The server is listening but nothing gets in from outside: the Alibaba Cloud security group doesn\'t allow TCP {port}. With an AccessKey, click "Allow now", or add it under Security group → Inbound in the console.',
  '连接 {port} 超时：阿里云安全组没放行 TCP {port}，或者 frps 没在运行。':
    "Connection to {port} timed out: the Alibaba Cloud security group doesn't allow TCP {port}, or frps isn't running.",
  '服务器上 {port} 端口没有程序在听：frps 没在运行，点「同步参数」重新装一遍。':
    'Nothing is listening on port {port} on the server: frps isn\'t running. Click "Sync settings" to reinstall.',
  '解析不了服务器地址：检查填的 IP 或域名。': "Can't resolve the server address: check the IP or domain.",
  '连不上：{code}': "Can't connect: {code}",
  'SSH 登录服务器': 'Log in to the server over SSH',
  '本机准备 frps {version}': 'Prepare frps {version} on this computer',
  上传到服务器: 'Upload to the server',
  '装成系统服务、写配置、放行系统防火墙': 'Install the system service, write the config, open the system firewall',
  装面板密钥: 'Install panel key',
  阿里云安全组放行: 'Allow in Alibaba Cloud security group',
  '启动本机 frpc': 'Start frpc on this computer',
  '目前只支持 Linux 服务器（检测到 {sys}）': 'Only Linux servers are supported for now (found {sys})',
  '服务器上没有 systemd，暂不支持自动部署': "The server has no systemd; automatic deploy isn't supported yet",
  '服务器上已经是 {version}': 'The server already has {version}',
  '服务器上的端口 {port} 已经被 {name} 占用：停掉它，或换一个 frpc 连接端口后再同步。':
    'Port {port} on the server is already used by {name}: stop it, or pick another frpc connection port and sync again.',
  'sudo 密码不对：请重新输入服务器密码': 'Wrong sudo password: enter the server password again',
  '在服务器上安装 frps 失败（退出码 {code}）：{log}': 'Installing frps on the server failed (exit code {code}): {log}',
  没选面板密钥: 'Panel key not selected',
  '新加 {n} 条规则': '{n} rules added',
  规则已经都在: 'All rules are already there',
  '没填 AccessKey：请在控制台手动放行': 'No AccessKey: add the rules in the console yourself',
  'frpc 被安全软件拦截或隔离了（frp 是开源的内网穿透工具，常被电脑管家、360、Windows 安全中心误报）。请在隔离区恢复它，并把 {dir} 加进信任区，然后点「启动」；文件已经被删时会自动重新下载。':
    'frpc was blocked or quarantined by security software (frp is an open-source tunneling tool that antivirus programs often flag by mistake). Restore it from quarantine, add {dir} to the trusted list, then click "Start"; if the file was deleted it will be downloaded again.',
  '还没部署 frps 到服务器：先在「云服务器」里点「部署」':
    'frps is not deployed yet: click "Deploy" under Cloud server first',
  '下载 frpc：{source}': 'Downloading frpc: {source}',
  '下载 frpc 失败：{msg}': 'Downloading frpc failed: {msg}',
  'frpc 已退出（{reason}）': 'frpc exited ({reason})',
  '不支持这个系统：{os} {arch}': "This system isn't supported: {os} {arch}",
  '下载 frp {version} 失败，试过的来源都不行：{list}。可以在「设置 · 网络与代理 · GitHub 下载来源」里加镜像。':
    'Downloading frp {version} failed from every source: {list}. You can add a mirror in Settings · Network & proxy · GitHub download sources.',
  '下载的 {name} 校验不通过（SHA256 {got}），已删除。可能被网络或镜像篡改，请换个来源再试。':
    'The downloaded {name} failed verification (SHA256 {got}) and was deleted. It may have been altered by the network or a mirror; try another source.',
  '解压 {name} 失败：{log}': 'Extracting {name} failed: {log}',
  'frp 安装包里没有 {name}': "The frp package doesn't contain {name}",
  '家庭版不能被远程桌面连接：要换专业版，或改用别的远程软件':
    "Home edition can't accept Remote Desktop connections: upgrade to Pro, or use other remote software",
  支持被远程桌面连接: 'Can accept Remote Desktop connections',
  远程桌面已开启: 'Remote Desktop is on',
  远程桌面没开: 'Remote Desktop is off',
  '端口 {port}': 'Port {port}',
  '在「设置 → 系统 → 远程桌面」里打开': 'Turn it on in Settings → System → Remote Desktop',
  '本机 {port} 端口在听': 'Port {port} is listening on this computer',
  '本机 {port} 端口没有在听': "Port {port} isn't listening on this computer",
  '远程桌面服务（TermService）没在运行': "The Remote Desktop service (TermService) isn't running",
  '网络级身份验证（NLA）已开': 'Network Level Authentication (NLA) is on',
  '网络级身份验证（NLA）没开': 'Network Level Authentication (NLA) is off',
  没登录前不给出桌面画面: 'No desktop is shown before logging in',
  '建议打开：公网端口上没登录就能看到登录界面':
    'Recommended: otherwise anyone on the public port can see the login screen',
  读不出账户锁定策略: "Couldn't read the account lockout policy",
  '账户锁定已开（连续输错 {n} 次锁定）': 'Account lockout is on (locks after {n} wrong attempts)',
  '没开「账户锁定」：公网端口会被扫描、反复试密码':
    'Account lockout is off: public ports get scanned and passwords guessed repeatedly',
  '建议：安全组只放行常用的访问 IP；或用管理员运行 net accounts /lockoutthreshold:10':
    'Suggestion: allow only the IPs you use in the security group, or run net accounts /lockoutthreshold:10 as administrator',
  登录账号要设密码: 'The login account needs a password',
  '空密码的账号 Windows 默认不许远程登录；用这台电脑的 Windows 账号和密码连':
    "By default Windows doesn't allow remote login for accounts without a password; connect with this computer's Windows account and password",
  '上一个部署 / 同步还没做完': "The previous deploy or sync hasn't finished",
  'frpc（本机）': 'frpc (this computer)',
  'frps（服务器）': 'frps (server)',
  配置格式不对: 'Invalid configuration',
  '面板密钥丢了（本机加密区里没有）：输入一次服务器密码重新部署，会重新装一把密钥':
    "The panel key is missing from this computer's encrypted store: enter the server password and redeploy to install a new key",
  '要登录服务器，请输入密码': 'Enter the password to log in to the server',
  '服务器的指纹变了（记下的是 {expected}，这次是 {got}）：服务器重装过系统，或者有人冒充这台服务器。确认是自己重装的，点「信任新指纹」再试。':
    'The server\'s fingerprint changed (recorded {expected}, got {got}): the server was reinstalled, or someone is impersonating it. If you reinstalled it yourself, click "Trust new fingerprint" and try again.',
  'SSH 登录失败：用户名或密码不对（{msg}）': 'SSH login failed: wrong user name or password ({msg})',
  '连不上 {server}:{port}：请确认 IP 正确，并在阿里云安全组里放行 SSH 端口（{msg}）':
    "Can't reach {server}:{port}: check the IP and allow the SSH port in the Alibaba Cloud security group ({msg})",
  '{server}:{port} 拒绝连接：SSH 端口不对或 sshd 没开（{msg}）':
    "{server}:{port} refused the connection: wrong SSH port, or sshd isn't running ({msg})",
  '解析不了服务器地址 {server}：检查填的 IP 或域名（{msg}）':
    "Can't resolve server address {server}: check the IP or domain ({msg})",
  '服务器用户不是 root，改服务器配置要用 sudo：请输入一次密码':
    "The server user isn't root, so changes need sudo: enter the password once",
  '往服务器装面板密钥失败：{log}': 'Installing the panel key on the server failed: {log}',
}
