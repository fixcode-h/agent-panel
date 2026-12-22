# ADR 0102：小工具「远程桌面（frp）」：经自己的云服务器转发本机远程桌面

状态：已接受（2026-12-11 用户看过设计稿和效果图后定，已实施） · 2026-12-11

- 影响范围：`shared/tools/frp/`（数据结构、frps / frpc 配置、安全组规则、日志归类）、`server/tools/frp/`（配置与加密存放、程序包下载校验、SSH 部署与同步、frpc 进程、阿里云安全组、连通测试、远程桌面检查、接口）、`shared/api-contract/tools.ts`（`frp*`）、`server/page-events.ts`（推送 `frp`）、`server/index.ts`（启动时按设置自动连）、`web/src/components/tools/frp/`、`web/src/components/tools/registry.tsx`、web/src/lib/demo/demo-frp.ts（已删）
- 关系：ADR 0058（外部访问，2026-12-10 随整个功能删除）作废后，这个工具**不恢复面板的外网访问**，只把用户配的本机端口（默认 Windows 远程桌面 3389）转到云服务器；旧 frp 代码从 1435cfe^ 搬回复用了下载、日志归类、连接测试的部分
- 设计稿：项目文件 `designs/frp远程桌面小工具-设计稿.md`，效果图 `designs/frp远程桌面小工具-效果图/`，实测截图 `designs/frp远程桌面小工具-实测截图/`

## 背景

用户 2026-12-11 要在「小工具」里加 frp 客户端：在面板里启动 frpc、配参数；填云服务器（目前期望阿里云）的 IP 和账号密码，把本机下好的 frps 部署上去并同步参数；默认接通 Windows 远程桌面，别的电脑用远程桌面连云服务器就能进这台电脑。

## 决策

1. **用户定的 5 条**：SSH 密码默认「记住」（加密存，可换成面板密钥或每次输）；远程桌面默认走公网端口（不做 frp 私密访问）；不做开机自启，frpc 由面板管理，面板退出远程也断；阿里云 AccessKey 自动放行安全组进一期；端口默认 frpc 连接 7000、映射段 33890–33899，都可配置。
2. **凭据**：SSH 密码、面板私钥、frp 令牌、阿里云 AccessKey Secret 只进 `server/secrets`（命名空间 `tool:frp`，AES-256-GCM，不进备份），网页只拿到「设没设」和末 4 位；`frpc.toml` 用 `{{ .Envs.AGENT_PANEL_FRP_TOKEN }}` 模板，令牌经环境变量交给 frpc，不落明文；服务器上 `frps.toml` 权限 600。
3. **服务器侧**：frps 装成 systemd 服务 `agent-panel-frps`（`/usr/local/bin/agent-panel-frps`、`/etc/agent-panel-frp/`），`allowPorts` 只放映射端口段，强制 TLS；写配置前 `frps verify`，端口被占用直接报；非 root 用 `sudo -S`。第一次连上记主机指纹（TOFU），对不上拒绝连接，用户点「信任新指纹」才换。
4. **程序包**：frp 版本和各平台 SHA256 写死在 `shared/tools/frp/config.ts`（当前 0.72.0），经面板的 GitHub 多来源下载（`fetchPackage`），校验不过删掉报错。
5. **阿里云**：签名 v1 调 ECS OpenAPI，按公网 IP 找实例和安全组，只加缺的入方向规则（描述 `agent-panel-frp`），结果缓存；没填 AccessKey 时给出规则文字照着去控制台加。
6. **界面**：小工具注册表加一项 `frp`，一页五张卡（状态与地址 / 云服务器与部署 / 阿里云安全组 / 参数与映射 / 检查）；改动先进草稿，底部未保存条；要登录服务器的动作先存草稿再做；同步前先对比服务器上的配置；进度由服务端推送，不轮询。

## 不做

- 开机自启、frp 私密访问（stcp / visitor）、自动升级检查：二期再看。
- 改 Windows 系统设置（开远程桌面、设账户锁定）：要管理员权限，只检查和给办法。

## 补充（2026-12-11）：阿里云走「账号授权」

用户要「把阿里云 CLI 加到账号授权里，frp 选阿里云时直接从账号里下拉选云服务器 / 轻量服务器的 IP」，并且「账号授权的要能给 Agent 用」。

- 「账号授权」注册表（`shared/integrations.ts`）加 `aliyun`：浏览器授权跑 `aliyun configure --mode OAuth`，备用的 AccessKey 授权跑 `configure --mode AK`。aliyun 的交互提示每问一次新建一个读取器，答案不能一次性塞进 stdin，所以定义里写 `auth.prompts`（看到哪句提示答什么），`server/exec/prompt-answer.ts` 照输出逐个作答；要填几项的 token 用 `auth.tokenFields`，设置页按它出几个输入框。凭据只交给 aliyun 自己存（`~/.aliyun/config.json`），面板不保存。授权后和 gh 一样列进 Agent 的「已经授权可用的工具」。
- frp 调阿里云接口：填了 AccessKey 用 AccessKey（原来的签名直连），否则用账号授权里登录的 CLI（`runIntegration`）。两条路同一个 `AliyunCall` 接口（`server/tools/frp/aliyun-api.ts`）。
- 服务器下拉（`POST /tools/frp/aliyun/servers`）：ECS 全地域 `DescribeInstances`；轻量应用服务器 `swas-open ListInstances` 每个账号每分钟只能调 10 次，只查优先的 8 个地域并在下拉下面说明。结果缓存 5 分钟，可手动刷新。选中后填 IP 并记下实例、地域、类型。
- 轻量应用服务器没有安全组，放行写进它的防火墙（`ListFirewallRules` / `CreateFirewallRule`），配置里 `aliyun.kind` 区分 `ecs` / `swas`。
- 登录状态变化在网页里发一个窗口事件（`web/src/lib/integrations/changed.ts`），frp 页听到就重取状态，不轮询。
- 没在真实阿里云账号上跑过：OAuth 登录要 RAM 管理员先把身份分配给阿里云 CLI 应用；CLI 的输出和轻量服务器接口按文档和源码写的。
- 一键安装没有 winget / brew 时（用户 2026-12-11 在 Windows 上遇到），面板自己下载：定义里 `download` 按「平台-架构」写官方地址（阿里云 CDN 在前，GitHub Release 按下载来源设置走镜像在后）和 SHA256，`server/update/fetch-binary.ts` 下载、核对、解压到数据目录 `bin/`，安装任务带进度。找到的工具不在 PATH 里时把目录补进面板进程的 PATH，Agent 的子进程继承后能直接用。阿里云 CLI 钉在 3.6.3，升级要连四个包的校验值一起换。

## 补充（2026-12-11）：不默认启动 frpc，客户端单独部署

用户：「我要的就是不要默认启动 frpc」「部署只是部署服务器，客户端需要单独按钮点击部署」。

- 「面板打开时自动连接」默认关；以前默认开时保存过的配置由迁移 0021 关掉一次，之后用户自己打开的保留。这一行不再是整行 `<label>`，只有开关本身能点。
- 「部署到服务器」只装 frps，不再启动本机 frpc。「同步参数」改了令牌和端口，本机 frpc 正在跑时按新参数重连，没在跑的不替用户启动。
- 本机 frpc 由「远程桌面」卡片的按钮管：本机还没有 frpc 时按钮叫「部署客户端」（下载、核对 frpc 再连上），有了叫「启动」。

## 补充：服务器 frps 卡片与页面重排（2026-12-11）

用户反馈服务器上已装 frps 却还显示「部署到服务器」，也看不到 frps 状态、页面空着一大片。

- 部署状态以服务器为准：测试登录、查 frps 状态时发现服务器上有面板装的 frps，就把 `deployed` 补上（版本、架构不同也改）；查到没装就清掉。换服务器地址时连同上一台的 frps 状态一起作废。
- 新增「服务器 frps」卡片（`FrpsCard`）：登录服务器现查一次（`frps/status`，不轮询；进页面时距上次超过 5 分钟、且不用每次输密码才自动查），显示版本、连接端口是否在监听、开机自启、启动时间、内存、系统和最近 40 行 journalctl；可刷新、重启、停止（先确认）、启动（`frps/action`，只开放 systemctl 的这三个动作）。部署、同步参数从服务器卡片挪到这里，按钮按状态显示「部署到服务器 / 更新到 X / 重新部署」，部署、同步完自动再查一次。
- 页面按容器宽度分两栏（`@5xl`）：左边本机（远程桌面、参数、检查），右边服务器（frps、云服务器、阿里云安全组），窄时回到单栏。
- 阿里云 CLI 报错去掉终端控制字符；查 ECS 时个别地域连不上先单独重试一次，还不行合成一句提示，不再一个地域一行。

## 补充：状态以服务器实查为准、本机和远端解耦（2026-12-22）

用户反馈服务器上已经装了 frps 还显示「部署到服务器」，本机「启动」是灰的，非得重新部署一次才能启动本机 frpc；并指出阿里云 CLI 登录了还要填 AccessKey 不合理。

- 「服务器 frps」卡片填了服务器就去查（以前只在有部署记录时才查，面板重启或记录被清后一直显示「部署到服务器」）；没查过、查不到时不显示部署按钮，查不到只显示原因，接口也不再当错误返回（页面不重复弹报错）。测试登录成功时顺手再查一次。
- 本机 frpc 的启动、停止、面板打开时自动连接、连通测试都不再要求「部署过」：服务器那边没有 frps 时 frpc 自己重连，状态卡片只提示一句。
- 查 frps 时把服务器上的 frps.toml 读回来和本机参数比对（令牌只在服务端比），对不上的项列在卡片上，「同步参数」变成主按钮。
- 阿里云：「账号授权」里登录了 CLI 就只用 CLI，AccessKey 输入框不显示；没登录时先给「去账号授权登录阿里云」，AccessKey 收在折叠条里当备用。调用顺序也改成 CLI 优先。
