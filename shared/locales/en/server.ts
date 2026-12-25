/** 英文词典的一部分，键是中文原文 */
export const EN_SERVER: Record<string, string> = {
  请求格式不对: 'Invalid request',
  '没有这些设置，或者不能从这里改：{keys}': 'Unknown settings, or not changeable here: {keys}',
  // 生成 Agent / 工作流
  '格式不对，已让 Agent 修正。': 'Output was malformed; asked the agent to fix it.',
  已停止: 'Stopped',
  '{error}。请确认已安装 {cli}（{hint}），或在设置里填写路径。':
    '{error}. Make sure {cli} is installed ({hint}), or set its path in Settings.',
  '{cli} 执行失败：{detail}': '{cli} failed: {detail}',
  没有更多信息: 'No further details',
  '{cli} 两次都没有按格式输出：{error}': '{cli} returned malformed output twice: {error}',
  '未知的 Agent：{cli}': 'Unknown agent: {cli}',
  '{cli} 没有配置 RPC 协议': '{cli} has no RPC protocol configured',
  '{cli} 在设置里被停用了': '{cli} is disabled in Settings',
  要优化的角色不存在: 'The role to refine no longer exists',
  要优化的工作流不存在: 'The workflow to refine no longer exists',
  '找不到这次生成，可能已过期': 'Generation not found; it may have expired',
  找不到这次生成: 'Generation not found',
  '找不到这次查询，可能已过期': 'Lookup not found; it may have expired',
  找不到这次查询: 'Lookup not found',
  '{cli} 退出码 {code}': '{cli} exited with code {code}',
  '回复里没有 JSON': 'The reply contains no JSON',
  '模型信息格式不对：{error}': 'Malformed model info: {error}',
  '模型信息补全已关闭，请先在「设置 · Agent」里打开': 'Model info lookup is off. Turn it on in Settings → Agent first.',

  // 数据导入导出
  '有任务正在执行，等它们结束后再操作': 'Tasks are running. Try again after they finish.',
  '正在从以前的对话里找教训，先在后台任务里停下来，或者等它找完':
    'Looking through past conversations for lessons. Stop it under background jobs first, or wait for it to finish.',
  这类数据不能清理: 'This kind of data can’t be cleared',
  请选择要导出的数据: 'Select data to export',
  '不是 Agent 面板导出的数据文件': 'Not a data file exported from Agent Panel',
  '这份备份是很早的版本导出的，里面的旧格式这个版本已经转换不了，没有导入，现有的数据没有变。先退出面板，另外下载 {version}（GitHub Releases 里有），把环境变量 AGENT_PANEL_DATA 指到一个空文件夹再启动它（别让它用现在的数据目录，旧版本会把新数据存坏），在那里导入这份备份、重新导出一份，再回到这个版本导入新导出的那份。':
    'This backup was exported by a very old version, in a format this version can no longer convert. Nothing was imported and your current data is unchanged. Quit the panel, download {version} separately (available on GitHub Releases), and start it with the AGENT_PANEL_DATA environment variable set to an empty folder (do not let it use your current data folder: the old version would damage newer data). Import the backup there, export it again, then come back to this version and import the new file.',
  '这个对话的全文还是旧格式，这个版本读不了，这里只有你发过的消息':
    'The full text of this conversation is still in an old format this version cannot read; only your own messages are shown here',
  '数据文件里有不认识的路径：{path}': 'Unrecognized path in data file: {path}',
  '正在导入数据，等它完成后再操作': 'An import is in progress. Try again when it finishes.',
  '备份文件里「{path}」的内容不完整，没有导入，现有的数据没有变':
    '"{path}" in the backup file is incomplete. Nothing was imported and your data is unchanged.',
  '「{path}」没有写完整（应有 {want} 字节，实际 {got}）':
    '"{path}" was not fully written (expected {want} bytes, got {got})',
  '{error}（数据目录里的文件正被占用，关掉还在跑的后台命令、Agent 进程和打开着的文件再试）':
    '{error} (a file in the data folder is in use; close running background commands, agent processes and open files, then try again)',
  '上次导入没做完，原来的数据还在 {dir}。先重启面板换回来，再导入':
    'The last import did not finish and your original data is still in {dir}. Restart the panel to put it back, then import.',
  '没有导入，现有的数据没有变：{error}': 'Nothing was imported and your data is unchanged: {error}',
  '导入失败，已经换回原来的数据：{error}': 'Import failed and your original data was put back: {error}',
  '导入失败：{error}。原来的数据也没能换回来（{rollback}），都还在 {dir}，重启面板会再换一次':
    'Import failed: {error}. Your original data could not be put back either ({rollback}). It is all still in {dir}; restarting the panel tries again.',
  '备份里的旧格式没转换成（{name}）：{error}': 'Could not convert the old format in the backup ({name}): {error}',
  '{kind}有 {size}，一个备份文件最多装 {max}，装不下。请退出面板后直接复制整个数据目录：{dir}':
    '{kind} is {size}, but a backup file holds at most {max}. Quit the panel and copy the whole data folder instead: {dir}',
  '选的数据一共 {size}（{kinds}），一个备份文件最多装 {max}。请分几次导出，每次少选几类；单独一类就超过的，退出面板后直接复制整个数据目录：{dir}':
    'The selected data is {size} in total ({kinds}), but a backup file holds at most {max}. Export in several goes with fewer kinds each time; if a single kind is over the limit, quit the panel and copy the whole data folder instead: {dir}',

  // 检测 / 模型列表
  检测超时: 'Detection timed out',
  读取版本超时: 'version check timed out',
  '退出码 {code}': 'Exit code {code}',
  未知错误: 'Unknown error',
  'ChatGPT 账号': 'ChatGPT account',
  'Codex 返回错误：{error}': 'Codex returned an error: {error}',
  'Codex 没有返回模型列表': 'Codex didn’t return a model list',
  'Codex 返回的模型列表是空的': 'Codex returned an empty model list',
  'Claude Code 没有返回模型列表': 'Claude Code didn’t return a model list',
  'Claude Code 没有返回账号额度': 'Claude Code didn’t return account limits',
  'Claude Code 返回错误：{error}': 'Claude Code returned an error: {error}',
  'Claude 账号': 'Claude account',
  '没找到本机安装的 {cli}': '{cli} isn’t installed on this machine',
  '默认模型（config.toml）': 'Default model (config.toml)',
  '审查用的模型（review_model）': 'Review model (review_model)',
  'Command Code 账号': 'Command Code account',
  'Pi 已配置的提供方': 'providers configured in Pi',
  '环境变量 ANTHROPIC_MODEL': 'ANTHROPIC_MODEL environment variable',
  'opus 对应的模型': 'Model used for opus',
  'sonnet 对应的模型': 'Model used for sonnet',
  'haiku 对应的模型': 'Model used for haiku',
  'settings.json 里的默认模型': 'Default model in settings.json',
  'settings.json / 环境变量': 'settings.json / environment variables',

  // Codex 沙箱和权限请求
  'Codex 的 Windows 沙箱初始化失败（{reason}），命令和改文件都无法执行。可以在终端里运行一次 codex 按提示完成沙箱设置，或在设置里把 Codex 的权限改成「完全访问」。':
    'Codex’s Windows sandbox failed to initialize ({reason}), so it can’t run commands or edit files. Run codex once in a terminal and follow the prompts to set up the sandbox, or set Codex’s permission to “Full access” in Settings.',
  启动会话失败: 'Failed to start session',
  '无法续接之前的会话（thread not found）：{error}': 'Couldn’t resume the previous session (thread not found): {error}',
  '运行命令：{cmd}': 'Run command: {cmd}',
  运行一条需要越过沙箱的命令: 'Run a command outside the sandbox',
  '目录：{dir}': 'Directory: {dir}',
  '允许写入目录：{dir}': 'Allow writing to directory: {dir}',
  修改沙箱以外的文件: 'Edit files outside the sandbox',
  联网: 'network access',
  '访问 {paths}': 'access to {paths}',
  '、': ', ',
  '，': ', ',
  '需要额外权限：{what}': 'Needs extra permissions: {what}',
  越过沙箱: 'bypass the sandbox',
  有一个问题需要你回答: 'A question needs your answer',
  '写入文件：{file}': 'Write file: {file}',
  '修改文件：{file}': 'Edit file: {file}',
  '访问网页：{url}': 'Fetch web page: {url}',
  '使用工具：{name}': 'Use tool: {name}',

  // 工具调用
  被拒绝: 'Denied',
  新建: 'New',
  删除: 'Delete',
  修改: 'Edit',
  写入: 'Write',
  失败: 'Failed',
  接口没有返回模型输出: 'The API returned no model output',
  '{seconds} 秒内没有响应': 'No response within {seconds} seconds',
  工具: 'Tool',
  网页搜索: 'Web search',
  '查询 MCP 工具': 'Look up MCP tools',
  查看图片: 'View image',
  查找文件: 'Find files',
  打开网页: 'Open web page',
  待办: 'Todos',
  更新待办清单: 'Update todo list',
  '{n} 项': '{n} {n|item|items}',
  '第 {a}–{b} 行': 'lines {a}–{b}',
  '从第 {a} 行': 'from line {a}',
  '前 {n} 行': 'first {n} lines',
  命令: 'Command',
  '（还有 {n} 个字符没有显示）': '({n} more characters not shown)',

  // 执行
  执行出错: 'Execution error',
  已中断: 'Interrupted',
  已关闭: 'Closed',
  '{method} 没有响应（已等 {wait}）': '{method} did not respond (waited {wait})',
  进程还在运行: 'the process is still running',
  进程已经退出: 'the process has exited',
  'stderr 最后几行：': 'last lines of stderr:',
  'stderr 没有输出': 'stderr is empty',
  '找不到命令「{cmd}」': 'Command not found: “{cmd}”',
  解析输出出错: 'Output parse error',
  '进程树未在 5 秒内退出，先结束等待': 'The process tree did not exit within 5 seconds; stopped waiting',
  '你回答了「{title}」：{answer}': 'You answered “{title}”: {answer}',
  '你允许了：{title}': 'You allowed: {title}',
  '你拒绝了：{title}': 'You denied: {title}',
  '你拒绝了：{title}（第 {n} 次，已让它停下来问你）':
    'You denied: {title} (time {n}; told the agent to stop and ask you)',
  ' 或 ': ' or ',
  '· 模型「{model}」走的是 Command Code 官方服务，不是你在 providers.json 里接的接口。想用自己的接口，请把模型换成「{alt}」（模型下拉的「配置文件」分组里）。':
    '· Model “{model}” is routed through Command Code’s own service, not the provider you set up in providers.json. To use your own provider, switch the model to “{alt}” (under the “Config file” group in the model dropdown).',
  '· 和模型服务的连接中途断开了。常见于一次要输出很长的内容（例如写入一个大文件）时，连接被服务端或代理断开；可以点「继续执行」重试，或者换一个接口、让角色分几次写。':
    '· The connection to the model service dropped. This often happens when a single response is very long (such as writing a large file) and the server or a proxy cuts the connection. Click “Resume” to retry, switch to another provider, or have the role write in smaller pieces.',
  '· 模型接口拒绝了这段聊天记录（input.content 无效或缺失）。常见于在同一个对话里换了模型：Codex 的会话里留着上一个模型的工具调用，新模型接不上。如果反复出现，请新建一个对话。':
    '· The model API rejected this conversation history (input.content is invalid or missing). This often happens after switching models in the same conversation: the Codex session still contains tool calls from the previous model, which the new model cannot use. If it keeps happening, start a new conversation.',
  '找不到执行这一步的角色，可能已被删除': 'The role for this step wasn’t found; it may have been deleted',
  '角色「{name}」已停用': 'Role “{name}” is disabled',
  '项目目录不存在：{dir}': 'Project directory doesn’t exist: {dir}',
  '（未设置）': '(not set)',
  '<角色设定>': '<instructions>',
  '超过 {n} 分钟没有完成，已停止': 'Stopped after not finishing within {n} minutes',
  '{error}。请确认已安装 {cli}（{hint}），或在设置里填写可执行文件的完整路径。':
    '{error}. Make sure {cli} is installed ({hint}), or set the full path to its executable in Settings.',
  '{cli} 执行失败（{reason}）：': '{cli} failed ({reason}):',
  '进程被外部结束，信号 {signal}': 'process was killed externally, signal {signal}',
  '{cli} 执行失败：': '{cli} failed:',
  '原始输出：': 'Raw output:',

  // 本地目录
  主目录: 'Home',

  // 接口校验
  只接受来自本机的访问: 'Only local access is allowed',
  浏览器扩展只能从本机连接: 'The browser extension can only connect from this computer',
  '浏览器扩展没有配对：请在面板里重新加载扩展': 'The browser extension is not paired: reload it from the panel',
  '请求太大，超过了 {mb} MB': 'Request too large: over {mb} MB',
  不接受其他网站发来的请求: 'Requests from other sites are not accepted',
  '请求必须是 JSON': 'Request body must be JSON',
  分类不存在: 'Category not found',
  主角色不存在: 'Main role not found',
  工作流至少要有一个流程: 'A workflow needs at least one flow',
  '流程 id 重复': 'Duplicate flow id',
  '流程「{flow}」里有重复的节点 id': 'Flow “{flow}” has duplicate node ids',
  '流程「{flow}」的节点 id 不能是 start / end': 'Node ids in flow “{flow}” can’t be start / end',
  '流程「{flow}」里的节点连成了环：{cycle}，执行时会一直等不到上游':
    'Nodes in flow “{flow}” form a cycle: {cycle}. They would wait on their upstream forever.',
  '流程之间循环调用：{cycle}': 'Flows call each other in a loop: {cycle}',
  '分类「{name}」已存在': 'Category “{name}” already exists',
  内置分类不能删除: 'Built-in categories can’t be deleted',
  角色不存在: 'Role not found',
  '正在被工作流使用：{names}，请先从工作流中移除': 'Used by workflows: {names}. Remove it from them first.',
  '「{name}」': '“{name}”',
  工作流不存在: 'Workflow not found',
  '项目分类「{name}」': 'project category “{name}”',
  '项目「{name}」': 'project “{name}”',
  '正在被使用：{names}，请先改用其他工作流': 'In use by {names}. Switch them to another workflow first.',
  项目分类不存在: 'Project category not found',
  默认对话角色不存在: 'Default chat role not found',
  请为项目选择子对话默认工作流: 'Choose a default workflow for sub-conversations',
  可选工作流不存在: 'An optional workflow was not found',
  父对话不存在: 'Parent conversation not found',
  子对话不能再创建子对话: 'A sub-conversation cannot create another sub-conversation',
  子对话必须和父对话在同一个项目: 'A sub-conversation must belong to the same project as its parent',
  '子对话又开始执行了，等这一轮结束再收尾': 'The sub-conversation is running again. Wrap it up after this round ends',
  找不到这个角色: 'Role not found',
  请先选择本地目录: 'Choose a local folder first',
  'npm run {k}': 'npm run {k}',
  '构建：{cmd}': 'Build: {cmd}',
  '测试：{cmd}': 'Test: {cmd}',
  '文档：{dir}': 'Docs: {dir}',
  '文档目录：{dir}': 'Docs folder: {dir}',
  '当前分支：{b}': 'Current branch: {b}',
  没有检测到版本控制: 'No version control detected',
  '版本控制：{vcs}': 'Version control: {vcs}',
  '技术栈：{label}': 'Stack: {label}',
  没有识别出技术栈: 'Stack not identified',
  '构建命令：{cmd}': 'Build command: {cmd}',
  '测试命令：{cmd}': 'Test command: {cmd}',
  项目不存在: 'Project not found',
  '教训文件读取失败：{error}': 'Couldn’t read the lessons file: {error}',
  '这些教训文件格式不对，没有改动：{error}': 'These lesson files are malformed and were left untouched: {error}',
  请填写文档根的完整路径: 'Enter the full path of the docs root',
  文档根要写完整路径: 'The docs root must be a full path',
  '只有文档放在项目外的 P4 / SVN 项目能改共用文档根':
    'Only P4 / SVN projects that keep docs outside the project can change the shared docs root',
  '改文档根失败：{error}': 'Failed to change the docs root: {error}',
  '教训文件写入失败：{error}': 'Couldn’t write the lessons file: {error}',
  项目教训写入失败: 'Couldn’t save project lessons',
  教训文件的维护说明没有结束标记: 'The lessons file header is missing its end marker',
  '第 {n} 行在教训标记之外，无法识别：{line}': 'Line {n} is outside any lesson marker and can’t be recognized: {line}',
  '第 {n} 行不是「字段: 值」的形式：{line}': 'Line {n} is not in “field: value” form: {line}',
  '第 {n} 行的教训没有 {end} 结束标记': 'The lesson at line {n} has no {end} end marker',
  '第 {n} 行的教训缺 title': 'The lesson at line {n} has no title',
  '第 {n} 行的 paths 要写成 JSON 数组': 'paths at line {n} must be a JSON array',
  '第 {n} 行的 tags 要写成 JSON 数组': 'tags at line {n} must be a JSON array',
  '第 {n} 行的 enabled 只能是 true 或 false': 'enabled at line {n} must be true or false',
  '第 {n} 行的 history 要写成 JSON 数组': 'history at line {n} must be a JSON array',
  '第 {n} 行的教训不符合格式：{error}': 'The lesson at line {n} is invalid: {error}',
  保存版本格式不对: 'Invalid save version.',
  '项目在别处被修改过，请刷新后重试': 'This project was changed elsewhere. Refresh, then try again.',
  项目顺序格式不对: 'Invalid project order',
  '项目顺序里有不存在的项目：{id}': 'Project order contains an unknown project: {id}',
  '项目顺序里有重复的项目：{id}': 'Project order contains a duplicate project: {id}',
  '项目顺序里缺了项目，要列出全部项目': 'Project order is missing projects; list every project',
  这个项目还没有选择目录: 'No directory selected for this project yet',
  '无法读取项目文件：{error}': 'Couldn’t read project files: {error}',
  '目录不存在：{dir}': 'Directory doesn’t exist: {dir}',
  '无法读取目录：{error}': 'Couldn’t read directory: {error}',
  目录已经不在了: 'The folder is gone',
  请输入文件夹名: 'Enter a folder name',
  '文件夹名不能包含 \\ / : * ? " < > |，也不能以点或空格结尾':
    'Folder names can’t contain \\ / : * ? " < > | or end with a dot or space',
  '「{name}」已经存在': '“{name}” already exists',
  '新建文件夹失败：{error}': 'Couldn’t create folder: {error}',

  // 安装 / 卸载 CLI
  '没有权限写入安装目录。请用管理员身份打开终端运行下面的命令。':
    'No permission to write to the install directory. Open a terminal as administrator and run the command below.',
  '没有权限写入 npm 的全局目录。可以在终端里用 sudo 运行下面的命令，或者把 npm 的全局目录改到自己的用户目录下。':
    'No permission to write to npm’s global directory. Run the command below with sudo in a terminal, or move npm’s global directory into your user folder.',
  '连不上 npm 仓库，请检查网络，或在「设置 · 网络与代理」里填写代理（也可以在终端里设置 npm 镜像）后重试。':
    'Cannot reach the npm registry. Check your network, or set a proxy in Settings · Network & proxy (you can also set an npm mirror in a terminal), then try again.',
  '安装失败，详细信息见下面的输出。': 'Install failed. See the output below for details.',
  '卸载失败，详细信息见下面的输出。': 'Uninstall failed. See the output below for details.',
  'del "{bin}" 并删除 "{data}"': 'del "{bin}" and delete "{data}"',
  已删除: 'Deleted',
  'PATH 里先找到的是 {path}（{version}），已改用 npm 安装的 {npm}。':
    '{path} ({version}) comes first on PATH; switched to the npm-installed {npm}.',
  旧版本: 'older version',
  '没有找到 {command}，没法运行安装命令。可以把下面的命令复制到终端里运行。':
    "Couldn't find {command}, so the install command can't run. Copy the command below and run it in a terminal.",
  '没有找到 brew。': 'brew not found.',
  '{url} 返回 {status}': '{url} returned {status}',
  查询最新版本: 'Checking latest version',
  '查询最新版本：{url}': 'Checking latest version: {url}',
  '没有拿到版本号（返回的不是版本号，可能是这个地区访问不了官方下载地址）':
    "Didn't get a version number (the response wasn't a version; the official download site may not be reachable from this region)",
  '最新版本 {version}': 'Latest version {version}',
  读取版本清单: 'Reading version manifest',
  '版本清单里没有这个平台：{platform}': 'The version manifest has no build for this platform: {platform}',
  '下载 {url}（{size}）': 'Downloading {url} ({size})',
  大小未知: 'unknown size',
  '下载 {version}': 'Downloading {version}',
  '已下载 {size}，{speed}/s': 'Downloaded {size}, {speed}/s',
  '已下载 {size}，{seconds} 秒没有收到数据（{limit} 秒没有数据会改用 npm 安装）':
    'Downloaded {size}, no data for {seconds}s (switches to npm after {limit}s without data)',
  '接着上次的下载：已有 {size}': 'Resuming the previous download: {size} already here',
  '{seconds} 秒没有收到数据，下载卡住了': 'No data for {seconds}s, the download is stuck',
  '下载完成，校验 SHA256…': 'Download finished, verifying SHA256…',
  校验文件: 'Verifying file',
  '文件校验没通过（SHA256 对不上），已删除，请重试':
    'File verification failed (SHA256 mismatch). It was deleted; please try again',
  运行安装: 'Running installer',
  '官方下载地址连不上：{error}': "Can't reach the official download site: {error}",
  '改用 npm 安装（npm 按面板的代理和 npm 镜像设置下载）':
    "Installing with npm instead (npm uses the panel's proxy and npm mirror settings)",
  '已取消。': 'Canceled.',
  '下载好了，但运行安装没有成功（{reason}），详细信息见下面的输出。':
    "Downloaded, but the installer didn't succeed ({reason}). See the output below for details.",
  '没有找到 npm。请先安装 Node.js（https://nodejs.org），它自带 npm。':
    'npm not found. Install Node.js first (https://nodejs.org); it includes npm.',
  '超过 10 分钟还没有完成，已停止。可以复制下面的命令到终端里运行。':
    'Stopped after 10 minutes without finishing. You can copy the command below and run it in a terminal.',
  '已经执行了卸载，但还能找到 {path}。它不是 npm 、Homebrew 或官方安装脚本装的，请手动删除这个文件，或用安装它的方式卸载。':
    'Uninstall ran, but {path} is still there. It wasn’t installed by npm, Homebrew or the official install script; delete it manually or uninstall it the way it was installed.',
  '安装完成，但还找不到「{command}」。可能需要重新打开终端或重启本服务让 PATH 生效，或者在下面填写可执行文件的完整路径。':
    'Installed, but “{command}” still can’t be found. You may need to reopen your terminal or restart this server for PATH to update, or enter the full path to the executable below.',
  '更新命令执行完了，但运行的 {path} 还是 {version}。可能还有另一份旧的装在别处，请在下面的「可执行文件」里填新版本的完整路径。':
    'The update command finished, but {path} is still {version}. An older copy may be installed elsewhere; enter the full path to the new version under “Executable” below.',
  '未知的 Agent': 'Unknown agent',
  '安装命令执行完了，但运行时报错：{error}。多半是安装没有完整完成：这个 Agent 还在别处运行（终端或面板里的对话）时，Windows 上它的文件被占用替换不了。请先关掉它再点「安装」，或查看下面输出里安装脚本的报错。':
    'The install command finished, but running it fails: {error}. The install most likely did not complete: on Windows, if this agent is still running elsewhere (a terminal or a conversation in the panel), its files are locked and cannot be replaced. Close it and click Install again, or check the install script errors in the output below.',
  'npm 通过环境变量里的代理 {proxy} 访问 {registry}':
    'npm reaches {registry} through the proxy {proxy} from environment variables',
  '代理 {proxy} 连不上，npm 直连 {registry}': 'Proxy {proxy} is unreachable; npm connects to {registry} directly',
  'npm 通过系统代理 {proxy} 访问 {registry}': 'npm reaches {registry} through the system proxy {proxy}',
  'npm 通过设置里的代理 {proxy} 访问 {registry}': 'npm reaches {registry} through the proxy {proxy} from Settings',
  查不到最新版本: 'Couldn’t find the latest version',
  没有这个操作: 'Operation not found',

  // 任务
  '面板关闭或重启时任务还在执行，已中断。点「继续执行」从中断的节点接着做（会续接那个节点的 Agent 会话）。':
    'The task was interrupted because the panel closed or restarted while it was running. Click “Resume” to pick up from the interrupted step (its agent session will be resumed).',
  '面板重启时这件事还没收尾，已经不在执行。接着做就发消息，会重新拉起 CLI 接着做。':
    'This work was not finished before the panel restarted and is no longer running. Send a message to continue; the CLI will be started again.',
  '中断时还有没处理的提问 / 确认：{list}，已经作废；继续执行后 AI 需要的话会重新问。':
    'Unanswered questions / approvals at the time of the interruption were discarded: {list}. After you resume, the AI will ask again if it still needs them.',
  聊天: 'Chat',
  任务所属的项目已经不存在: 'The task’s project no longer exists',
  '执行出错：{error}': 'Execution error: {error}',
  '保存对话失败，这之后的内容重启面板后可能丢失：{error}':
    'Failed to save the conversation; anything after this may be lost when the panel restarts: {error}',
  任务不存在: 'Task not found',
  找不到这个子任务: 'Subtask not found',
  没有这条后台命令: 'Background command not found',
  这个子任务已经结束了: 'This subtask has already finished',
  缺少项目: 'Project is required',
  '项目还没有指定工作流，请选择一个工作流或改用直接对话':
    'This project has no workflow yet. Choose a workflow or use direct chat instead.',
  请选择对话的角色: 'Choose a role to chat with',
  '任务正在执行，请等它完成或先停止': 'The task is running. Wait for it to finish or stop it first.',
  '撤回的时候对话又开始执行了：文件已经退回，对话没有撤回，等这一轮结束再撤一次':
    'The conversation started another turn during the rewind. The files were rolled back but the messages were not. Rewind again when the turn ends',
  '撤回的时候对话又开始执行了：对话没有撤回，等这一轮结束再撤一次':
    'The conversation started another turn during the rewind, so nothing was rewound. Rewind again when the turn ends',
  '{why}。后面开的 {n} 个子对话已经停下、没有归档，要接着做就到子对话里点「继续执行」':
    '{why}. {n} sub-conversations opened after this message were stopped but not archived. To keep one going, open it and click Resume',
  '这一轮没有正常结束，消息留在对话里，发一条消息或点「继续执行」会处理':
    'This turn did not finish normally. The message is kept in the conversation and will be handled when you send a message or click Continue.',
  任务正在执行: 'The task is running',
  只有失败或停止的任务可以继续: 'Only failed or stopped tasks can be resumed',
  这个请求已经结束了: 'This request has already ended',

  // 更新面板
  'GitHub 返回 {status}（访问太频繁，约 {minutes} 分钟后恢复）':
    'GitHub returned {status} (rate limited; try again in about {minutes} minutes)',
  'GitHub 返回 {status}': 'GitHub returned {status}',
  下载中: 'Downloading',
  '等待任务结束（还有 {n} 个）': 'Waiting for tasks to finish ({n} still running)',
  '正在停止正在执行的任务…': 'Stopping running tasks…',
  // 强制更新后，问用户要不要继续被打断的任务
  '有 {n} 个任务被强制更新打断': '{n} tasks were interrupted by the forced update',
  '强制更新停掉了这些任务正在做的事。勾选的任务会接着往下执行，没勾选的不处理。':
    'The forced update stopped what these tasks were doing. Checked tasks continue where they left off; unchecked ones are left as they are.',
  '被打断时：{doing}': 'Interrupted at: {doing}',
  未命名项目: 'Untitled project',
  '整组勾选：{name}': 'Select all in {name}',
  '{on}/{n} 个': '{on}/{n}',
  '继续执行选中的任务（{n}）': 'Resume selected tasks ({n})',
  稍后再说: 'Later',
  '已在后台继续 {ok} 个任务': 'Resuming {ok} tasks in the background',
  '已在后台继续 {ok} 个任务，{failed} 个没能继续':
    'Resuming {ok} tasks in the background; {failed} could not be resumed',
  '{failed} 个任务没能继续，可能已经被删除或状态不允许':
    '{failed} tasks could not be resumed; they may have been deleted or are in a state that cannot resume',
  这次更新已经结束: 'This update has already finished',
  '还在下载，下载完才能强制更新': 'Still downloading; force update is available once the download finishes',
  '新版本 {version} 已下载，等后台任务（{names}）和所有任务结束后再替换并重启。不想等就到「设置 · 版本更新」点「强制更新」':
    'Version {version} is downloaded. Files are replaced and the panel restarts after the background jobs ({names}) and all tasks finish. To skip the wait, use "Force update" under Settings · Updates',
  '后台任务还在跑：{names}。等它们做完，或者确认停掉再退回':
    'Background jobs are still running: {names}. Wait for them to finish, or confirm stopping them before going back',
  '正在停下后台任务…': 'Stopping background jobs…',
  '等待后台任务结束（还有 {n} 个）': 'Waiting for background jobs to finish ({n} left)',
  '等待任务结束（还有 {n} 个），后台任务还有 {m} 个':
    'Waiting for tasks to finish ({n} left), plus {m} background jobs',
  '{names} 等 {n} 个': '{names} and more ({n} in total)',
  '新版本 {version} 已下载，等所有任务结束后再替换并重启':
    'Version {version} downloaded; files will be replaced after all tasks finish',
  '下载速度太慢，连接超时了，请重试': 'The download is too slow and timed out. Please try again.',
  '下载没有返回分段数据：{url}': 'The server did not return a partial response: {url}',
  '下载的数据比要求的多：{url}': 'The server sent more data than requested: {url}',
  '下载不完整（{got}/{want} 字节）：{url}': 'Incomplete download ({got}/{want} bytes): {url}',
  '写入文件失败（{url}）': 'Failed to write the file ({url})',
  解压中: 'Extracting',
  '解压失败：{error}': 'Extraction failed: {error}',
  '包里缺少 server.mjs 或 dist，可能下载不完整':
    'The package is missing server.mjs or dist; the download may be incomplete',
  替换文件: 'Replacing files',
  正在重启: 'Restarting',
  '检查更新失败：{error}': 'Failed to check for updates: {error}',
  '正在检查更新…': 'Checking for updates…',
  '已经是最新版本（{version}）': "You're on the latest version ({version})",
  '发现新版本 {version}，但现在不能更新：{error}':
    'Version {version} is available but cannot be installed now: {error}',
  '发现新版本 {version}，正在下载…': 'Version {version} is available, downloading…',
  '发现新版本 {version}，但暂时拿不到 GitHub API 的安装包地址，请到 GitHub Releases 手动下载':
    'Version {version} is available, but the package address is unavailable from the GitHub API. Download it manually from GitHub Releases',
  '这个版本没有可用的安装包地址，请到 GitHub Releases 手动下载':
    'This release has no usable package address; download it manually from GitHub Releases',
  '已更新到 {version}，正在重启': 'Updated to {version}, restarting',
  '从源码运行时请用 git 更新，只有发布的包能在这里更新':
    'Running from source: update with git. Only released packages can update here.',
  '正在更新到 {tag}（{phase}），请稍等': 'Updating to {tag} ({phase}), please wait',
  '新版本已经下载完，还在等（{phase}）；可以直接强制更新':
    'The new version is downloaded and still waiting ({phase}); you can force the update',
  '超过 {n} 分钟没有进展，已作废，重新开始': 'No progress for over {n} minutes, so it was abandoned and restarted',
  '正在更新到 {tag}（{phase}），等它结束再退回':
    'Updating to {tag} ({phase}); wait for it to finish before rolling back',
  '有任务正在执行，请等它完成或先停止再更新':
    'Tasks are running. Wait for them to finish or stop them before updating.',
  '读取版本列表失败：{error}': 'Failed to load releases: {error}',
  '找不到版本 {tag}': 'Version not found: {tag}',
  准备中: 'Preparing',
  找不到这次更新: 'Update not found',
  '找不到这个 API': 'API not found',

  // 附件
  上传的内容不对: 'Invalid upload',
  '「{name}」超过 {size} MB': '“{name}” exceeds {size} MB',
  不是附件: 'Not an attachment',
  附件已经不在了: 'The attachment no longer exists',
  '工作流已经被删除，只能按任务创建时的工作流继续':
    'The workflow was deleted; you can only resume with the workflow the task was created with',
  '改名为 {path}': 'renamed to {path}',
  这个文件不在任务的改动里: "This file is not among the task's changes",
  '这个文件在任务开始前就有没提交的改动，撤销会一起丢掉，请在编辑器里手动处理':
    'This file had uncommitted changes before the task started, and reverting would discard them too. Please handle it in your editor',
  '撤销失败：{error}': 'Revert failed: {error}',
  文件不在项目目录里: 'The file is not inside the project directory',
  恢复失败: 'Restore failed',
  '…（差异太长，只显示前面一部分）': '… (the diff is too long; only the beginning is shown)',
  '项目不是 git 仓库，不能用独立分支执行': 'The project is not a git repository, so it cannot run on a separate branch',
  '项目还没有任何提交，不能用独立分支执行': 'The project has no commits yet, so it cannot run on a separate branch',
  创建独立分支失败: 'Failed to create the separate branch',
  '重建独立工作区失败：{error}': 'Failed to rebuild the separate workspace: {error}',
  '已经尝试重建（分支 {branch}，目录 {dir}），没有留下半个工作区。可以到原目录跑 git worktree prune 和 git branch -d {branch} 清掉残留后再试一次；或者把这个对话的独立分支删掉，让它回到原目录执行。':
    'Tried to rebuild it (branch {branch}, folder {dir}) and left nothing half-created. In the project folder, run git worktree prune and git branch -d {branch} to clear the leftovers and try again, or delete this conversation’s separate branch so it runs in the project folder.',
  '这个目录不是 git 仓库': 'This directory is not a git repository',
  '没有这个分支：{branch}': 'There is no branch named {branch}',
  切换分支失败: 'Failed to switch branches',
  '切换分支失败：{error}': 'Failed to switch branches: {error}',
  提交改动失败: 'Failed to commit the changes',
  暂存改动失败: 'Failed to stage the changes',
  '合并到「{branch}」时有冲突或那个目录里有未提交的改动挡住了，目录没有改动。可以在那里手动合并分支 {name}。':
    'Merging into "{branch}" hit a conflict or was blocked by uncommitted changes in that directory; the directory was not changed. You can merge branch {name} manually there.',
  '算不出两个分支的共同基点，给不出双方的提交记录':
    'Cannot find the common base of the two branches, so the commit history of both sides is unavailable',
  '双方的提交记录（合并前先看清各自为什么这么改，按 project-vcs 技能 git.md 的「合并审查」做）：':
    'Commits on both sides (read why each side changed things before merging; follow the Merge review section of git.md in the project-vcs skill):',
  '·「{branch}」{count} 个提交，改 {files} 个文件：{commits}':
    '· "{branch}": {count} commits, {files} files changed: {commits}',
  '（还有 {n} 个提交没列出，需要时自己看 git log）': ' ({n} more commits not listed; run git log if needed)',
  没有提交: 'no commits',
  '两边都改过这些文件：{list}。必须逐文件核对有没有盖掉对方的改动，核对结论写进合并结论。':
    'Both sides changed these files: {list}. Check each file to be sure no change was overwritten, and write the result into the merge conclusion.',
  这个任务没有待处理的独立分支: 'This task has no pending separate branch',
  '· {cli} 好像没有登录，或者登录已经过期。请在终端里{how}，登录后回来点「继续执行」。':
    '· {cli} does not seem to be logged in, or the login has expired. In a terminal, {how}, then come back and click "Continue".',
  '{cli} 已经 {n} 分钟没有任何输出，可能卡在登录、网络重连或交互式确认上。再过 {n} 分钟还没有输出会自动停止；也可以现在停止后检查一下。':
    '{cli} has printed nothing for {n} minutes. It may be stuck on a login, a network reconnect or an interactive prompt. It will be stopped if there is still no output after another {n} minutes; you can also stop it now and take a look.',
  '{cli} 连续 {n} 分钟没有任何输出，已停止。': '{cli} printed nothing for {n} minutes and was stopped.',
  '最后的输出：': 'Last output:',
  '运行 claude，在里面输入 /login': 'run claude and type /login',
  '运行 codex login': 'run codex login',
  '运行 cmdc，按提示登录': 'run cmdc and follow the login prompt',
  '运行 pi，在里面输入 /login': 'run pi and type /login',
  运行它并按提示登录: 'run it and follow the login prompt',
  '你确认了「{title}」的结果，接着往下执行': 'You approved the result of "{title}"; continuing',
  '你确认了「{title}」，改了 {n} 项决策：{list}。交给 Agent 按你的选择重出一版':
    'You approved "{title}" and changed {n} decision(s): {list}. Sent back to the Agent to redo it with your choices',
  '你退回了「{title}」：{answer}': 'You sent "{title}" back: {answer}',
  '你追问了「{title}」：{answer}': 'You asked about "{title}": {answer}',
  '「{title}」完成了，看一下结果再继续': '"{title}" is done. Check the result before continuing',
  推送到远端并合并主干: 'Push to remote and merge into the main branch',
  '被拦下的操作：\n{target}': 'Blocked operation:\n{target}',
  '门禁的原因：{reason}': 'Why it was blocked: {reason}',
  'Agent 说你要求的：{reason}': 'What the agent says you asked for: {reason}',
  评审门禁: 'Review gate',
  '分支：{branch}': 'Branch: {branch}',
  '这个对话里只问这一次，回答会记住。': 'Asked only once in this conversation; your answer is remembered.',
  缺少文件路径: 'Missing file path',
  参数不对: 'The request is not valid',
  '名字只能是单个文件名，不能带路径分隔符或 ..': 'The name must be a single file name without path separators or ..',
  '内容太大，最多 {kb} KB': 'The content is too large; at most {kb} KB',
  已经有一个同名的文件或目录了: 'A file or folder with that name already exists',
  不能重命名项目目录: 'The project folder cannot be renamed',
  不能删除项目目录: 'The project folder cannot be deleted',
  '目录里还有内容，不能删除': 'The folder is not empty, so it cannot be deleted',
  只能删除文件或目录: 'Only files and folders can be deleted',
  '这个项目不是 git 仓库，看不到改动对比': 'This project is not a git repository, so there is no diff to show',
  '这个文件还没提交过，下面是它的完整内容': 'This file has not been committed yet; its full content follows',
  不支持的搜索方式: 'Unsupported search mode',
  任务没有工作目录: 'The task has no working directory',
  只能查看项目目录里的文件: 'Only files inside the project folder can be viewed',
  不是图片: 'Not an image',
  文件已经不在了: 'The file is gone',
  校验中: 'Verifying',
  '下载校验文件失败：{status}': 'Failed to download the checksum file: {status}',
  '校验文件里没有 {name}': '{name} is missing from the checksum file',
  '这个版本的发布里没有校验文件（SHA256SUMS），无法确认安装包完整、没被改过，已取消更新。可以到 GitHub Releases 手动下载':
    'This release has no checksum file (SHA256SUMS), so the package cannot be verified as complete and untampered. The update was cancelled; you can download it manually from GitHub Releases',
  '下载的包校验不通过，可能下载不完整，请重试':
    'The downloaded package failed verification and may be incomplete. Please try again',
  检查新版本: 'Checking the new version',
  '新版本没能装好，已经退回原来的版本：{error}':
    'The new version could not be installed, so the previous version was restored: {error}',
  '新版本没能装好：{error}。退回原来的版本也失败了：{back}。请关掉 Agent 面板后重新解压原来的包':
    'The new version failed to install: {error}. Rolling back also failed: {back}. Quit Agent Panel and extract the original package again',
  '从源码运行时请用 git 切换版本': 'When running from source, use git to switch versions',
  没有可以退回的版本: 'No previous version to go back to',
  '退回失败：{error}': 'Failed to go back: {error}',
  '需要访问令牌：请用启动时显示的地址打开面板':
    'Access token required: open the panel from the address shown at startup',
  需要访问令牌: 'Access token required',
  '这个面板打开了访问令牌。Windows 上右键托盘图标选「打开面板」；其他系统请打开终端里显示的带 token 的地址。':
    'This panel requires an access token. On Windows, right-click the tray icon and choose Open panel; elsewhere, open the address with the token shown in the terminal.',
  '正在自动续接会话重试（第 {n}/{max} 次）…': 'Resuming the session automatically (attempt {n}/{max})…',
  '已自动续接会话（第 {n} 次），从中断的地方继续了。':
    'Automatically resumed the session (attempt {n}) and continued from where it broke off.',
  '已自动续接 {n} 次，仍然失败。': 'Still failing after {n} automatic resumes.',
  '连接中断后续接不上原来的会话，已开新会话重新执行。':
    'After the connection dropped, the original session could not be resumed, so the turn was rerun in a new session.',
  '{why}。已丢掉旧会话、开新会话用完整提示重新执行这一步。':
    '{why}. Dropped the old session and started a new one to rerun this step with the full prompt.',
  '{why}。已丢掉旧会话、开新会话重新执行这一轮，之前的对话按长度裁剪后一起带上了。':
    '{why}. Dropped the old session and started a new one to rerun this turn, carrying over the earlier conversation (clipped to fit).',
  '{why}。已丢掉旧会话、开新会话重新执行这一轮。':
    '{why}. Dropped the old session and started a new one to rerun this turn.',
  '{cli} 找不到原来的会话（可能被 CLI 清理了）':
    '{cli} couldn’t find the original session (the CLI may have cleaned it up)',
  '{cli} 的会话存在别的项目目录里，面板没法回答它「要不要分叉到当前目录」':
    '{cli}’s session lives in another project directory, and the panel can’t answer its “fork into the current directory?” prompt',
  '模型接口拒绝了 {cli} 这个会话的历史（常见于中途换了模型或网关）':
    'The model API rejected this {cli} session’s history (common after switching models or gateways mid-conversation)',
  '模型 {model} 不支持设置思考强度（{effort}），已去掉思考强度重新执行；面板重启前这个模型都不再传思考强度。':
    'Model {model} doesn’t support setting the reasoning effort ({effort}), so it was rerun without it; until the panel restarts, no effort will be passed for this model.',
  '模型 {model} 之前报过不支持设置思考强度，这一轮没有传思考强度（{effort}）；面板重启前这个模型都不再传。':
    'Model {model} reported earlier that it doesn’t support setting the reasoning effort, so this turn ran without it ({effort}); until the panel restarts, no effort will be passed for this model.',
  '模型请求失败，正在自动重试（第 {n}/{max} 次）：{error}':
    'Model request failed; retrying automatically ({n}/{max}): {error}',
  '模型请求失败，正在自动重试：{error}': 'Model request failed; retrying automatically: {error}',
  '这一轮没有响应，已自动重试 {n} 次（等待放宽到 {wait}）…':
    'This turn got no response. Retried {n} time(s) automatically (waiting up to {wait})…',
  '已自动重试 {n} 次，仍然没有响应。': 'Still no response after {n} automatic retries.',
  '已自动重试 {n} 次，这一轮继续做完了。': 'Retried {n} time(s) automatically and finished the work in this turn.',
  '这一轮 {cli} 没有返回任何内容，这条要求没有被处理':
    'This turn produced no output from {cli}, so the request was not handled',
  '这次没有拿到 {cli} 报告的用量，下面的 token 和费用统计不可信（不代表没有消耗）。':
    'No usage was reported by {cli} for this turn, so the token and cost figures below are unreliable (it does not mean nothing was consumed).',
  '这次没有拿到 {cli} 的任何输出和用量：这条要求很可能没有被处理，可以重发或换一个模型再试。':
    'No output or usage was reported by {cli} for this turn: the request was probably not handled. Send it again or try another model.',
  服务出错: 'Server error',
  连接超时: 'connection timed out',
  域名解析失败: 'DNS lookup failed',
  连接被拒绝: 'connection refused',
  连接被重置: 'connection reset',
  证书校验失败: 'certificate verification failed',
  '{error}。当前使用代理 {proxy}，请确认代理能访问 GitHub。':
    '{error}. Using proxy {proxy}; make sure it can reach GitHub.',
  '{error}。访问不了 GitHub 时，可以在「设置 · 网络与代理」里填写本机代理。':
    "{error}. If GitHub isn't reachable, set a local proxy in Settings · Network & proxy.",
  '{cli} 没有按格式给出新的文件内容，可以再试一次':
    "{cli} didn't return the new file content in the expected format; try again",
  '找不到这次优化，可能已过期': "Can't find this optimization; it may have expired",
  找不到这次优化: "Can't find this optimization",
  'Codex 没有返回': "Codex didn't respond",
  已压缩上下文: 'Context compacted',
  '压缩了 {freed} token（{before} → {after}）': 'Compacted {freed} tokens ({before} → {after})',
  '压缩前 {before} token': '{before} tokens before compaction',
  正在压缩: 'Compacting',
  压缩已停止: 'Compaction stopped',
  压缩失败: 'Compaction failed',
  压缩没有完成: 'Compaction did not finish',
  '对话太长，已裁剪后交给新会话': 'Conversation too long, trimmed and handed to a new session',
  '摘要写好了，下一轮开新会话带上': 'Summary written, the next turn starts a new session with it',
  '当前占用 {pct}%': '{pct}% of context used',
  '压缩前：{n} token': 'Before: {n} tokens',
  '压缩后：{n} token': 'After: {n} tokens',
  '上下文窗口：{n} token': 'Context window: {n} tokens',
  '当前占用：{pct}%': 'Context used: {pct}%',
  '已压缩上下文：下一轮会开新的会话，带上这份摘要':
    'Context compacted: the next turn starts a new session with this summary',
  '（更早的 {n} 条消息因为太长省略了）': '({n} earlier messages omitted because they were too long)',
  '已丢掉旧会话，把对话裁剪后开新会话接着做了。':
    'Dropped the old session and continued in a new one with the conversation trimmed down.',
  '已裁剪对话，新会话接上了': 'Conversation trimmed, the new session took over',
  '压缩没有生效（{before} → {after}）': 'Compaction had no effect ({before} → {after})',
  '压缩后的上下文没有比压缩前小，这次压缩没有起作用。':
    'The context is not smaller after compaction; this compaction had no effect.',
  '已在原会话里续了一轮，让模型分段读取，这一轮继续做完了。':
    'Continued one more turn in the same session, asking the model to read in smaller pieces; the turn finished.',
  '续了一轮，继续做完了': 'Continued one more turn and finished',
  '上下文刚压缩完就又满了。正在原会话里续一轮，提醒模型分段读取、只看需要的部分…':
    'The context filled up again right after compaction. Continuing one more turn in the same session and asking the model to read in smaller pieces and only what it needs…',
  '已在原会话里续过一轮，仍然失败。': 'Still failing after continuing one more turn in the same session.',
  '· {cli} 刚压缩完上下文就又被填满（自动压缩抖动），常见于档位的上下文上限设得太小、一次读进来的内容又太多。请在设置里把这个档位的上下文调大（Agent 模式建议不低于 {min}），或者让角色分段读取大文件。':
    "· {cli} filled its context again right after compacting (autocompact thrashing). This usually means the tier's context limit is too small and too much was read at once. Raise this tier's context in Settings (at least {min} is recommended in Agent mode), or have the agent read large files in pieces.",
  '（原始对话已经超过模型上限，连压缩请求也被拒绝，以下是面板裁剪后保留的记录）':
    '(The original conversation exceeded the context limit and even the compact request was rejected; below is the record the panel kept after trimming.)',
  '已压缩上下文：对话本身太长，模型连压缩请求都拒绝了，已改为裁剪后开新会话带上（保留最近的内容）':
    'Context compacted: the conversation itself was too long and the model rejected even the compact request, so the panel trimmed it and the next session carries the trimmed record (most recent content kept)',
  '这次请求的上下文已经超过 {cli} 的上限。正在丢掉旧会话，把对话裁剪后开新会话接着做…':
    "This request exceeded {cli}'s context limit. Dropping the old session and continuing in a new one with the conversation trimmed down…",
  '上下文占用达到 {n}%，自动压缩': 'Context usage reached {n}%, compacting automatically',
  '自动压缩失败：{error}': 'Auto-compact failed: {error}',
  只有对话任务可以这样做: 'Only chat tasks can do this',
  找不到这条消息: "Can't find this message",
  '{title}（分叉）': '{title} (fork)',
  '还没有会话，不需要压缩': 'No session yet, nothing to compact',
  '项目不是 git 仓库，没法审查改动': "The project isn't a git repository, so changes can't be reviewed",
  '审查相对 {branch} 的改动': 'Review changes against {branch}',
  审查这个对话改过的文件: 'Review the files changed in this conversation',
  '找不到分支「{branch}」': "Can't find the branch “{branch}”",
  '项目不是 git 仓库，没法和分支比；不写分支名就审查这个对话改过的文件':
    "The project isn't a git repository, so there's no branch to compare with. Leave out the branch name to review the files changed in this conversation",
  '没有可审查的改动：这个对话没改过文件，工作区里也没有还没提交的。要看已经提交的，发「/review 分支名」':
    'Nothing to review: this conversation changed no files and there are no uncommitted changes. To review committed work, send “/review branch-name”',
  '没有可审查的改动：工作区里没有还没提交的。要看已经提交的，发「/review 分支名」':
    'Nothing to review: there are no uncommitted changes. To review committed work, send “/review branch-name”',
  '这个对话改的已经合回去了，找不到它开始时的提交，看不出改了什么；发「/review 分支名」和分支比':
    "This conversation's changes are already merged and the commit it started from can't be found, so there's no way to tell what it changed. Send “/review branch-name” to compare with a branch",
  '没有可审查的改动：这个对话自己没改过文件，或者改的都撤回去了。子对话改的，进那个子对话里点「审查改动」':
    'Nothing to review: this conversation changed no files itself, or all its changes have been undone. For changes made by a sub-conversation, open it and click “Review changes” there',
  审查还没提交的改动: 'Review uncommitted changes',
  '这个 Agent 没有用户级的{kind}目录': 'This agent has no user-level {kind} directory',
  '名字只能用字母、数字、. _ -': 'Names may only use letters, digits, . _ -',
  名字不对: 'Invalid name',
  没有这一项: 'No such item',
  没有这个文件: 'No such file',
  '「{name}」已经有了': '“{name}” already exists',
  要填文件路径: 'Enter a file path',
  '路径只能填 Skill 目录里的相对路径': 'The path must be relative and inside the skill folder',
  '路径里不能有 {chars}': 'The path cannot contain {chars}',
  '只有 Skill 能带附件': 'Only skills can have extra files',
  'SKILL.md 用主文件的内容读写': 'Use the main file content to read or write SKILL.md',
  '文件太大，最多 {kb} KB': 'The file is too large; at most {kb} KB',
  '这个是目录，不能当文件写': 'This is a directory, not a file',
  '这是个链接，不能直接改内容': 'This is a symlink; edit its target file instead',
  '改名失败，原内容留在 {name}': 'Rename failed; the original content is kept as {name}',
  '这个目录里有 {n} 项以上，不能一次删，先清掉里面的文件':
    'This folder has more than {n} entries; delete the files inside first',
  '「{name}」是个目录，不能覆盖': '“{name}” is a directory and cannot be overwritten',
  不能把目录移到它自己里面: "A folder can't be moved into itself",
  '{file} 不是有效的 JSON，没有改动': '{file} is not valid JSON; nothing was changed',
  没有回应: 'No response',
  要填启动命令: 'A start command is required',
  '地址要以 http:// 或 https:// 开头': 'The URL must start with http:// or https://',
  // 外部访问
  这个地址不能访问面板: "This address can't access the panel",
  '这个系统不支持自动下载，请手动安装 cloudflared。':
    'Automatic download is not supported on this system. Install cloudflared manually.',
  下载到数据目录: 'Download to the data folder',
  '这台电脑上没有可用的一键安装方式，请手动安装。':
    'No one-click install method is available on this computer. Install it manually.',
  '{method} 退出码 {code}': '{method} exited with code {code}',
  '{name} 没有装上': '{name} was not installed',
  '正在下载 cloudflared，稍后再试': 'cloudflared is already downloading, try again later',
  '下载的 cloudflared 只有 {n} 字节，不是完整的程序':
    'The downloaded cloudflared is only {n} bytes, not a complete program',
  '下载的 cloudflared 不是这个系统能运行的程序（文件头 {magic}）':
    'The downloaded cloudflared is not a program this system can run (file header {magic})',
  '没能接上面板的工具（{error}），这一轮不能向你提问、也收不到执行中的补充':
    "Couldn't attach the panel's tools ({error}), so this turn can't ask you questions or receive notes you add while it runs",
  '模型请求失败，{s} 秒后第 {n}/{max} 次重试：{error}': 'Model request failed; retry {n}/{max} in {s}s: {error}',
  '自动重试 {n} 次后仍然失败：{error}': 'Still failing after {n} automatic retries: {error}',
  '第 {n} 次重试成功了，接着做。': 'Retry {n} succeeded, carrying on.',
  '压缩上下文失败：{error}': 'Context compaction failed: {error}',
  '面板的工具没接上（{error}）：缺的那些这一轮用不了，只能直接改文件、用普通命令跑；要这些工具就重开一轮':
    "Panel tools didn't connect ({error}). The missing ones aren't available this turn; edit files and run plain commands only, or start a new turn to get them back",
  原因未知: 'unknown reason',
  提示: 'Notice',
  '这个 Agent 不支持插件': "This agent doesn't support plugins",
  不支持这个操作: 'Unsupported action',
  先填包的来源: 'Enter a package source first',
  '命令超过 10 分钟没结束，已停止': 'The command ran for more than 10 minutes and was stopped',
  '命令失败（退出码 {code}）': 'Command failed (exit code {code})',
  '达到回合上限（{n}），停止这一轮': 'Reached the turn limit ({n}); this round was stopped',
  '为了马上处理新消息，停下了正在执行的命令': 'Stopped the running command to handle the new message right away',
  // 工作总结
  找不到这份报告: 'Report not found',
  直连: 'Direct connection',
  '代理 {proxy}': 'Proxy {proxy}',
  '本机代理 {proxy}': 'Local proxy {proxy}',
  '尝试过的路径：{paths}。': 'Paths tried: {paths}.',
  '没有发现运行中的本机代理。': 'No running local proxy was found.',
  '访问不了 GitHub 时，可以在「设置 · 网络与代理」里填写本机代理。':
    "If GitHub isn't reachable, set a local proxy in Settings · Network & proxy.",
  // 任务记录丢失、从对话内容重建出来的标题
  恢复的对话: 'Recovered conversation',
  '父对话测试：{child} · {step}': 'Parent test: {child} · {step}',
  '第 {n} 步「{name}」失败，用时 {time}': 'step {n} "{name}" failed after {time}',
  '第 {n} 步「{name}」被停止了，没有跑完': 'step {n} "{name}" was stopped before it finished',
  '这条命令被停止了（不是自己跑完的），结论按未通过处理。':
    "The command was stopped (it didn't finish on its own), so it counts as failed.",
  '父对话被停止或归档，这批测试没有跑完，结论按未通过处理。':
    'The parent conversation was stopped or archived before these tests finished, so they count as failed.',
  找不到这次工具调用: 'This tool call was not found',
  // 模型设计（Blender）
  还没有模型: 'No model yet',
  这次工作流运行已经结束了: 'This workflow run has already ended',
  读不出改动: "Couldn't read the changes",
  '改动记录已经被 git 清理，没法撤销': 'The change record was cleaned up by git, so it can no longer be reverted',
  这个文件后来被删掉了: 'This file was deleted later',
  这一轮新建的文件后来又被改过: 'The file created in this turn was edited later',
  这一轮删掉的文件后来又建了回来: 'The file deleted in this turn was created again later',
  这一轮改过的地方后来又被改过: 'The lines changed in this turn were edited again later',
  这一轮没有记下改动: 'No changes were recorded for this turn',
  这一轮的改动已经撤销过了: 'The changes from this turn were already reverted',
  这个文件不在这一轮的改动里: 'This file is not among the changes from this turn',
  回收站里没有这一项: 'This item is not in the recycle bin',
  '「{name}」已经存在，不需要恢复': '"{name}" already exists; nothing to restore',
  读不到系统进程信息: 'Could not read system process information',
  '换了模型。这段对话是旧版面板记的，不知道之前走的哪个接口，旧会话不再续用：开了新会话，之前的对话按文字带过去，读过的文件、命令输出要用时会重新看。':
    'Model switched. This conversation was recorded by an older panel version, so the API it used is unknown and the old session won’t be resumed: a new session was started with the conversation so far carried over as text. Files and command output will be read again when needed.',
  '换模型时接口也换了（{from} → {to}），{cli} 的旧会话接不上：开了新会话，之前的对话按文字带过去，读过的文件、命令输出要用时会重新看。':
    'The API changed along with the model ({from} → {to}), so the old {cli} session can’t be resumed: a new session was started with the conversation so far carried over as text. Files and command output will be read again when needed.',
  '已从 {from} 换成 {to}，之前的会话不再续用，之前的对话会带给新会话。':
    'Switched from {from} to {to}. The previous session won’t be resumed; the conversation so far is carried over to the new session.',
  '{cli} 不能用 API': '{cli} cannot use an API',
  '设置还没保存完，稍等一下再点更新': 'Settings are still saving; wait a moment and click Update again',
  '{cli} 还没选能用的 API': '{cli} has no usable API selected yet',
  '这份报告是改版前生成的，没有存分项，没法再次生成；重新提炼这段时间吧':
    "This report was made before items were saved and can't be generated again; extract this period again instead",
  '模型配置里没有 {model}': '{model} is not in the model catalog',
  'Agent 规划好了，按这个方案开始改？': 'The agent finished planning. Start making changes with this plan?',
  '「关于我」最多 {n} 字': '"About me" can be at most {n} characters',
  '这是旧版的工作流任务，已经不能继续执行；要再做一次，请在父对话里启动工作流':
    'This is an old-style workflow task and can no longer run. To do it again, start the workflow from the parent conversation',
  '这次运行已经结束了，要再做一次请从父对话发起':
    'This run has already ended. To do it again, start it from the parent conversation',
  '这次运行已经结束了，要再做一次请在流程图里选中节点，退回到它重跑':
    'This run has ended; to do it again, select a node in the flow chart and rerun from it',
  '找不到这次运行用的工作流，可能已被删除': 'The workflow for this run was not found; it may have been deleted',
  '这些节点改了超过 {n} 轮：{nodes}。下次可以先在父对话里把需求聊清楚再起工作流':
    'These nodes were revised more than {n} times: {nodes}. Next time, clarify the requirements in the parent conversation before starting the workflow',
  执行这次工作流运行时出错: 'Error while running this workflow run',
  '开不了独立分支（{error}），这次运行直接在父对话的目录里改':
    "Could not open a separate branch ({error}); this run edits the parent conversation's directory directly",
  '父对话补充：{text}': 'Parent conversation added: {text}',
  '父对话把运行退回到「{node}」：{text}': 'Parent conversation sent the run back to "{node}": {text}',
  '父对话终止了这次运行：{why}': 'Parent conversation cancelled this run: {why}',
  父对话把这次运行的改动合回了: "Parent conversation merged this run's changes",
  父对话放弃了这次运行的改动: "Parent conversation discarded this run's changes",
  这次运行现在不在等确认: 'This run is not waiting for confirmation',
  '这不是 Agent 面板的安装包：只支持发布页上的 .zip 和 .tar.gz 包':
    'This is not an Agent Panel package. Only the .zip and .tar.gz packages from the releases page are supported',
  '包里没有可读的 package.json，不是 Agent 面板的安装包':
    'The package has no readable package.json, so it is not an Agent Panel package',
  '这不是 Agent 面板的安装包（包名是 {name}）': 'This is not an Agent Panel package (package name is {name})',
  '安装包里的版本号不对：{version}': 'Invalid version in the package: {version}',
  '这是 {pkg} 的安装包，当前系统是 {os}，请改选 {name}':
    'This package is for {pkg}, but this computer runs {os}. Pick {name} instead',
  没有收到安装包: 'No package was received',
  '这个安装包已经失效，请重新选择': 'This package is no longer available. Please pick it again',
  '{name} 登录前的准备没有完成（退出码 {code}）': '{name} did not finish preparing for sign-in (exit code {code})',
  登录信息的格式不对: 'The sign-in details are in the wrong format',
}
