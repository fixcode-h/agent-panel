/** 英文词典的一部分，键是中文原文：账号授权里的阿里云 CLI、frp 从阿里云账号选服务器 */
export const EN_ALIYUN: Record<string, string> = {
  '只传给本机的 {command}，由它自己保存，面板不保存。':
    'Passed only to {command} on this machine, which stores it itself; the panel does not keep it.',
  '用 {what} 授权': 'Authorize with {what}',
  阿里云防火墙: 'Alibaba Cloud firewall',
  '已在「账号授权」里登录阿里云（{account}）：部署和同步时自动放行下面的端口，AccessKey 不用填':
    'Signed in to Alibaba Cloud under Accounts ({account}): the ports below are opened automatically on deploy and sync, no AccessKey needed',
  '在「账号授权」里登录阿里云，或填 AccessKey，部署和同步时自动按公网 IP 找到实例并放行下面的端口；都不配就照着规则去控制台手动加':
    'Sign in to Alibaba Cloud under Accounts or enter an AccessKey, and deploy and sync will find the instance by its public IP and open the ports below; otherwise add the rules in the console by hand',
  '轻量应用服务器，放行写进它的防火墙': 'Simple Application Server: rules go into its firewall',
  '先在账号授权里登录阿里云（或填 AccessKey），再填服务器公网 IP':
    'Sign in to Alibaba Cloud under Accounts (or enter an AccessKey), then enter the server public IP',
  'ECS 云服务器': 'ECS instances',
  轻量应用服务器: 'Simple Application Servers',
  '在「账号授权」里登录阿里云后，可以直接从账号里选服务器':
    'Sign in to Alibaba Cloud under Accounts to pick a server from your account',
  去登录阿里云: 'Sign in to Alibaba Cloud',
  从阿里云账号里选服务器: 'Pick a server from your Alibaba Cloud account',
  '正在列出阿里云账号下的服务器…': 'Listing servers in your Alibaba Cloud account…',
  '账号下没有带公网 IP 的服务器': 'No servers with a public IP in this account',
  重新列出服务器: 'List servers again',
  '用下面填的 AccessKey 查的': 'Listed with the AccessKey below',
  '用「账号授权」里登录的阿里云 CLI 查的（{account}）':
    'Listed with the Alibaba Cloud CLI signed in under Accounts ({account})',
  '阿里云 CLI（aliyun）': 'Alibaba Cloud CLI (aliyun)',
  '授权后 Agent 可以直接用 aliyun 命令查看和管理阿里云资源（云服务器、轻量应用服务器、安全组等）；「远程桌面（frp）」也用它列出你的服务器。':
    'Once authorized, agents can use the aliyun command to view and manage Alibaba Cloud resources (ECS, Simple Application Servers, security groups…); Remote Desktop (frp) also uses it to list your servers.',
  '还没有登录阿里云。点「浏览器授权」（OAuth，要 RAM 管理员先把你的身份分配给阿里云 CLI 应用），或用 AccessKey 授权（建议用只给了所需权限的 RAM 子账号）。':
    'Not signed in to Alibaba Cloud. Use browser authorization (OAuth; a RAM admin must first assign your identity to the Alibaba Cloud CLI app), or authorize with an AccessKey (preferably a RAM user with only the permissions needed).',
  '阿里云接口 {action} 调得太快被限流了（{code}），过一分钟再试':
    'Alibaba Cloud API {action} was throttled ({code}); try again in a minute',
  '阿里云 CLI 没有登录：去「设置 · 账号授权」登录阿里云，或在小工具里填 AccessKey':
    'The Alibaba Cloud CLI is not signed in: sign in under Settings · Accounts, or enter an AccessKey in the tool',
  '阿里云 CLI 的输出不是 JSON：{out}': 'The Alibaba Cloud CLI output is not JSON: {out}',
  'ECS {region}：{msg}': 'ECS {region}: {msg}',
  '轻量应用服务器：{msg}': 'Simple Application Server: {msg}',
  '轻量应用服务器的接口每分钟只能调 10 次，只查了 {regions}；在别的地域的请直接填 IP':
    'The Simple Application Server API allows only 10 calls a minute, so only {regions} were checked; for other regions enter the IP directly',
  '轻量 {region}：{msg}': 'Simple Application Server {region}: {msg}',
  '这个阿里云账号下找不到公网 IP 是 {ip} 的云服务器或轻量服务器':
    'No ECS instance or Simple Application Server with public IP {ip} in this Alibaba Cloud account',
  '没填 AccessKey、也没在账号授权里登录阿里云：请在控制台手动放行':
    'No AccessKey and not signed in to Alibaba Cloud under Accounts: open the ports in the console by hand',
  // 一键安装没有包管理器时面板自己下载（server/update/fetch-binary.ts，阿里云 CLI 先用上）
  '这个系统没有可以直接下载的 {name}': 'No direct download of {name} for this system',
  '下载 {command} {version}（核对 SHA256）': 'Downloading {command} {version} (checking SHA256)',
  '从 {source} 下载': 'Downloading from {source}',
  '下载 {name} 失败，试过的来源都不行：{list}。可以在「设置 · 网络与代理 · GitHub 下载来源」里加镜像。':
    'Downloading {name} failed; every source was tried: {list}. You can add a mirror under Settings · Network & proxy · GitHub download sources.',
  '{name} 里没有 {entry}': '{entry} is not in {name}',
}
