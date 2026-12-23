/** 英文词典的一部分，键是中文原文：插件系统（设置 →「插件」、插件的设计模式页，ADR 0059） */
export const EN_PLUGINS: Record<string, string> = {
  扩展: 'Extensions',
  插件没有打开: 'Plugin is not enabled',
  '这一页来自插件，插件关掉或删除后就没有了。到设置 →「插件」里打开。':
    'This page comes from a plugin and goes away when the plugin is turned off or removed. Turn it on in Settings → Plugins.',
  '压缩包 · {name}': 'Zip · {name}',
  '本机目录 · {dir}': 'Local folder · {dir}',
  插件参数已保存: 'Plugin settings saved',
  保存后清除: 'Cleared when you save',
  '已设置（末 4 位 {tail}），输入新的替换': 'Set (ends with {tail}); type a new one to replace it',
  '已设置，输入新的替换': 'Set; type a new one to replace it',
  未设置: 'Not set',
  '对应环境变量 {env}': 'Environment variable {env}',
  保存参数: 'Save settings',
  '插件启动失败：{error}': 'Plugin failed to start: {error}',
  '已删除插件 {name}，保留了 {n} 个改过或在用的副本': 'Removed plugin {name}; kept {n} edited or in-use copies',
  '已删除插件 {name}': 'Removed plugin {name}',
  '正在统计会清掉的内容…': 'Checking what will be cleaned up…',
  '会删掉没改过、没人用的副本（先备份）：{list}': 'Unedited, unused copies will be deleted (backed up first): {list}',
  '本机没有要清掉的角色和工作流副本。': 'No role or workflow copies to clean up.',
  '下面这些会保留：': 'These will be kept:',
  含代码: 'Runs code',
  '上游 {name} {version}（{license}）': 'Upstream {name} {version} ({license})',
  '关掉插件 {name}': 'Turn off plugin {name}',
  '打开插件 {name}': 'Turn on plugin {name}',
  '关掉后保留了这些副本：': 'Kept these copies after turning it off:',
  '关掉插件「{name}」？': 'Turn off plugin “{name}”?',
  关掉: 'Turn off',
  '会停掉它的后台和工具，对话里不再挂它的工具，它带的钩子、测试步骤和「/」命令一起撤掉，它装的没改过的技能也一起删掉。':
    'Its background service and tools stop, conversations no longer get its tools, its hooks, test steps and / commands are withdrawn, and the unedited skills it installed are removed.',
  '删除插件「{name}」？': 'Remove plugin “{name}”?',
  '会永久删掉下面这些，没有回收站：': 'The following is deleted permanently; there is no trash:',
  '插件自己的数据：在插件里做的东西都在这里，例如 UI 设计的设计稿':
    'The plugin’s own data: everything you made in it, such as your designs in UI Design',
  '它的参数，和存在本机的令牌、密钥': 'Its settings, plus tokens and keys stored on this machine',
  '到本机目录的链接（{dir} 里的文件不动）': 'The link to the local folder (files in {dir} are not touched)',
  '插件包，连同留着退回用的上一版': 'The plugin package, including the previous version kept for rolling back',
  '以后可以重新链接，但删掉的数据找不回来。面板的其他功能不受影响。':
    'You can link it again later, but the deleted data cannot be recovered. Nothing else in the panel is affected.',
  '插件以后可以重新安装，但删掉的数据找不回来。面板的其他功能不受影响。':
    'You can reinstall the plugin later, but the deleted data cannot be recovered. Nothing else in the panel is affected.',
  '插件给面板加上一组能力（工具、技能、角色、工作流、页面），装在数据目录里，可以随时关掉或删除，删掉后面板其他功能不受影响。':
    'Plugins add a set of capabilities (tools, skills, roles, workflows, pages). They live in the data folder and can be turned off or removed at any time without affecting the rest of the panel.',
  插件仓库: 'Plugin repository',
  'GitHub 仓库（owner/repo）。仓库根上的 plugins.json 列出里面的插件；没有的话整个仓库当作一个插件。':
    'A GitHub repository (owner/repo). plugins.json at its root lists the plugins in it; without one, the whole repository is treated as a single plugin.',
  '这个仓库没有插件目录，可以直接把整个仓库当作插件安装。':
    'This repository has no plugin list; you can install the whole repository as one plugin.',
  '这个仓库的插件目录是空的。': 'This repository’s plugin list is empty.',
  插件目录: 'Plugin folder',
  '链接本机的插件构建目录，不复制：重新构建后关掉再打开插件就生效。':
    'Links a local plugin build folder without copying it: after rebuilding, turn the plugin off and on again.',
  '已更新插件 {name}': 'Updated plugin {name}',
  '已安装插件 {name}，打开开关后生效': 'Installed plugin {name}; turn it on to use it',
  更新插件: 'Update plugin',
  安装插件: 'Install plugin',
  '作者：{name}': 'Author: {name}',
  '已经装着 v{v}：会换成这个版本，参数和插件数据都保留。':
    'v{v} is installed: it will be replaced with this version. Settings and plugin data are kept.',
  '装着的那一份读不出版本：会换成这个版本，参数和插件数据都保留。':
    'The installed copy has no readable version: it will be replaced with this version. Settings and plugin data are kept.',
  '这个插件带代码，打开后会在本机以面板的权限运行（读写文件、启动程序、联网）。只安装你信任的来源。':
    'This plugin contains code. Once turned on it runs on this computer with the panel’s permissions (reading and writing files, starting programs, network access). Only install plugins from sources you trust.',
  '角色：{list}': 'Roles: {list}',
  '工作流：{list}': 'Workflows: {list}',
  '技能：{list}': 'Skills: {list}',
  '给 Agent 的工具服务：{list}': 'Tool servers for agents: {list}',
  '在用：{list}': 'In use: {list}',
  改过: 'Edited',
  在用: 'In use',
  // 检查更新、升级
  '上次检查 {time}': 'Last checked {time}',
  '升级到 v{v}': 'Upgrade to v{v}',
  '已更新到 v{v}': 'Updated to v{v}',
  '正在更新到 v{v}…': 'Updating to v{v}…',
  '等待更新到 v{v}': 'Waiting to update to v{v}',
  '更新到 v{v} 失败：{error}': 'Update to v{v} failed: {error}',
  一键更新: 'Update all',
  '正在更新…': 'Updating…',
  插件参数: 'Plugin settings',
  已开启的插件: 'Enabled plugins',
  加载出错: 'Failed to load',
  还没有开启的插件: 'No plugins enabled',
  '还没有开启的插件。先在「插件」页安装并打开插件，这里就会列出它的参数。':
    'No plugins are enabled. Install and turn on a plugin on the Plugins page, and its settings will appear here.',
  去插件页: 'Go to Plugins',
  参数设置: 'Settings',
  '这个插件没有可配置的参数。': 'This plugin has no settings.',
  运行状态: 'Status',
  能看这个文件的插件已经关掉了: 'The plugin that can view this file has been turned off',
  // 插件接口 3：插件带的钩子、测试步骤、「/」命令
  插件带的钩子: 'Hooks from plugins',
  '带来：': 'Adds:',
  '插件带的测试步骤：接在上面的步骤后面，同样按适用改动筛。关掉插件后自动撤掉；只想在这个项目不用就关掉开关。':
    'Test steps from plugins run after the steps above and are filtered by changed files the same way. They go away when the plugin is turned off; turn a switch off to skip one in this project only.',
  '适用改动：{globs}': 'Applies to: {globs}',
  '只在项目根有 {files} 时生效': 'Only when the project root has {files}',
  '在这个项目用「{name}」': 'Use “{name}” in this project',
  '没有这个插件钩子，插件可能关掉了': 'No such plugin hook. The plugin may have been turned off',
  脚本不在插件包里: 'The script is not inside the plugin package',
  '插件没在运行，或者服务端入口没有 hook()': 'The plugin is not running, or its server entry has no hook()',
  '插件 · {name}': 'Plugin · {name}',
  '钩子：{list}': 'Hooks: {list}',
  '测试步骤：{list}': 'Test steps: {list}',
  '「/」命令：{list}': '/ commands: {list}',
  '插件没有打开，或没有这一页': 'The plugin is not enabled, or has no such page',
  // 插件用到的开放模块面板没有（shared/plugins/host-modules-check.ts）
  '「ComfyUI 工作流」插件已下线：面板不再支持本机 ComfyUI，生图改用 GPT 生图插件。请在插件页卸载它':
    'The "ComfyUI workflows" plugin is retired: the panel no longer supports local ComfyUI; use the GPT image plugin for images. Please uninstall it on the Plugins page',
  '用到了面板准备去掉的模块 {list}{more}：现在照常能用，以后去掉了会加载不了。有新版就先升级；自己写的插件要换掉它们':
    'Uses panel modules that are going away: {list}{more}. It still works for now but will fail to load once they are removed. Upgrade if there is a newer version; if you wrote this plugin, stop using them',
  '这个版本的插件太旧：它要用的面板模块 {list}{more} 面板后来去掉了，要升级插件（不是升级面板）':
    'This plugin version is too old: it uses panel modules {list}{more}, which the panel has since removed. Upgrade the plugin, not the panel',
  '插件要用的面板模块 {list}{more} 这个面板没有：可能是面板太旧，要升级面板；也可能是插件太旧，要升级插件':
    'The plugin uses panel modules {list}{more}, which this panel does not have. Either the panel is too old and needs upgrading, or the plugin is',
  '插件要求更新的面板（插件接口 {api}，当前 {cur}），请先升级面板':
    'The plugin needs a newer panel (plugin API {api}, this panel has {cur}). Please upgrade the panel first',
  // 没加载起来的插件：原因、怎么办（server/plugins/broken.ts、web/src/plugins/BrokenCard.tsx、upgrade.ts）
  '依赖插件 {id} 装着但没加载起来，先处理它': 'Required plugin {id} is installed but did not load; fix that one first',
  '链接的本机目录 {dir} 里没有 plugin.json：目录可能挪走了，或者还没构建':
    'The linked local folder {dir} has no plugin.json: it may have been moved, or not built yet',
  '插件包不完整：里面没有 plugin.json': 'The plugin package is incomplete: it has no plugin.json',
  '插件包里的 JSON 文件读不出来：{error}': 'A JSON file in the plugin package cannot be read: {error}',
  没有加载: 'Not loaded',
  '安装记录丢了，不知道从哪装的': 'Install record is missing; source unknown',
  '升级插件到 v{v}': 'Upgrade plugin to v{v}',
  '换成市场里的 v{v}': 'Switch to market v{v}',
  '重新安装 v{v}': 'Reinstall v{v}',
  去升级面板: 'Upgrade the panel',
  '只是想让它恢复的话不用删：升级、重装都会保留它的数据。':
    'No need to remove it just to get it working again: upgrading or reinstalling keeps its data.',
  '没有新版可以升。它的数据还在，确定不要了再删。':
    'There is no newer version. Its data is still here; remove it only when you are sure you no longer need it.',
  '升级面板后它会自动恢复，不用重装；数据和参数都还在。':
    'It comes back by itself once the panel is upgraded; no reinstall needed. Its data and settings are still here.',
  '升级后数据和参数都保留。': 'Upgrading keeps its data and settings.',
  '把依赖的插件装上或升级好，它会自动恢复，不用重装；数据和参数都还在。':
    'Install or upgrade the plugins it requires and it comes back by itself; no reinstall needed. Its data and settings are still here.',
  '它是从 GitHub 链接包装的：重新包装一次就换上新的，数据和参数都保留。':
    'It was wrapped from a GitHub link: wrap it again to replace it. Its data and settings are kept.',
  '插件市场里有新版，可以直接换成它，数据和参数都保留。':
    'The plugin market has a newer version you can switch to. Its data and settings are kept.',
  '重新安装一次就换上一份好的，数据和参数都保留。':
    'Reinstall it to replace the damaged copy. Its data and settings are kept.',
  '它链接的是本机目录：在那边更新代码、重新构建，再点「重新链接」。':
    'It links to a local folder: update and rebuild the code there, then click “Link again”.',
  // 接在上一句后面，开头的空格是两句之间的
  '想改用市场里的版本，从下面「可安装」装。': ' To use the market version instead, install it from “Available” below.',
  '它是用压缩包装的：下载新版压缩包，从「其他方式安装」上传就会换掉旧版，数据和参数都保留。':
    'It was installed from a zip: download a newer zip and upload it under “Other ways to install” to replace the old version. Its data and settings are kept.',
  '先点上面的「刷新」看插件有没有新版本，没有就升级面板。数据和参数都还在，不用删。':
    'Click “Refresh” above to check for a newer plugin version; if there is none, upgrade the panel. Its data and settings are still here, so there is no need to remove it.',
  '点上面的「刷新」看有没有新版本；还没有就先留着，等插件出新版再升级，数据和参数都还在。':
    'Click “Refresh” above to check for a newer version. If there is none yet, leave it and upgrade once one is released; its data and settings are still here.',
  ' 等 {n} 个': ' and {n} in total',
  // 退回上一版（web/src/plugins/PluginCard.tsx）
  '已退回 {name} {version}': 'Rolled {name} back to {version}',
  '退回上一版 v{version}': 'Roll back to v{version}',
  '退回插件「{name}」的上一版？': 'Roll back plugin "{name}"?',
  退回: 'Roll back',
  '会从 v{current} 换回升级前的 v{version} 并重新启动插件，参数和插件数据不动。之后想回到 v{current} 可以再点一次退回。':
    'Switches from v{current} back to v{version}, the version before the upgrade, and restarts the plugin. Settings and plugin data are kept. To return to v{current}, roll back again.',
  // 插件在新会话开头的提示（server/exec/plugin-run.ts）
  '插件「{name}」：{text}': 'Plugin "{name}": {text}',
  // 项目设置里插件加的页，插件关掉后（web/src/components/projects/settings/PluginSectionPage.tsx）
  这一页来自的插件已经关掉或删除了: 'The plugin that added this page has been turned off or removed',
  // 设置 →「组件」里插件的示例组（web/src/components/settings/PluginSpecimens.tsx）
  '{name}（插件）': '{name} (plugin)',
  // 插件页重设计：顶上一行的市场仓库、刷新和其他方式安装，已安装 / 可安装两段（web/src/plugins/）
  '读取失败，显示的是 {time}的结果': "Couldn't refresh; showing results from {time}",
  换插件市场仓库: 'Change plugin market repository',
  插件市场仓库: 'Plugin market repository',
  其他方式安装: 'Other ways to install',
  '上传压缩包（.zip）': 'Upload a package (.zip)',
  '链接本机目录（开发）': 'Link a local folder (development)',
  链接本机目录: 'Link a local folder',
  主页: 'Homepage',
  '插件 {name} 的更多操作': 'More actions for plugin {name}',
  重新链接: 'Link again',
  打开主页: 'Open homepage',
  删除插件: 'Remove plugin',
  '还没有安装插件。从下面挑一个，或者用「其他方式安装」上传插件压缩包。':
    'No plugins installed yet. Pick one below, or upload a plugin package with "Other ways to install".',
  可安装: 'Available',
  '这个市场里的插件都装好了。': 'Every plugin in this market is already installed.',
  '还没读取插件市场，点上面的「刷新」从 GitHub 读取。':
    'The plugin market has not been loaded yet. Click Refresh above to load it from GitHub.',
  还没读取: 'not loaded yet',
  '{n} 个有新版本': '{n} with a new version',
  '这个项目没有打开「{name}」：在项目设置 →「能力」里打开':
    'This project hasn\'t turned on "{name}": turn it on in Project settings → Capabilities',
  '「{name}」只在打开了它的项目里生效': '"{name}" only works in projects that turned it on',
  '没有这个项目：{id}': 'No such project: {id}',
  '它依赖下面的插件，会先一起装上：': 'It depends on these plugins, which will be installed first:',
  '{name}：v{cur} 升到 v{latest}': '{name}: v{cur} → v{latest}',
  '{name}：v{latest}': '{name}: v{latest}',
  '依赖插件 {id} 版本太旧（要 {min} 或更新，现在是 {cur}）':
    'Required plugin {id} is too old (needs {min} or newer, has {cur})',
  '缺少依赖插件 {id}（{min} 或更新）': 'Missing required plugin {id} ({min} or newer)',
  '缺少依赖插件 {id}': 'Missing required plugin {id}',
  '依赖插件 {id} 要 {min} 或更新，插件市场里只有 {latest}':
    'Required plugin {id} needs {min} or newer, but the marketplace only has {latest}',
  '依赖插件 {id} 在插件市场里找不到，请先手动装上它':
    'Required plugin {id} is not in the marketplace; install it manually first',
  '插件市场里 {id} 的包实际是 {got}，没有安装': 'The marketplace package for {id} is actually {got}; not installed',
  '插件市场写着 {id} v{want}，但下载到的包是 v{got}（{tag}），没有安装：插件仓库的新版本可能还没发布成功，过几分钟点「刷新」再试，还不行请到插件仓库检查发布':
    'The marketplace lists {id} v{want}, but the downloaded package is v{got} ({tag}); not installed. The new version may not have been released yet: click Refresh in a few minutes, and if it still fails, check the release in the plugin repository',
  '{names} 依赖这个插件，先关掉它们再关这个': '{names} depend on this plugin; turn them off first',
  '{names} 依赖这个插件，先删掉它们再删这个': '{names} depend on this plugin; remove them first',
  // 插件接口 11：托管进程
  '{sec} 秒内没起来（{last}）': 'Did not start within {sec} seconds ({last})',
  连不上: 'connection refused',
  '插件 {id} 没开着或没装': 'Plugin {id} is not enabled or not installed',
  '插件 {plugin} 没有托管进程 {id}': 'Plugin {plugin} has no managed process {id}',
  '进程退出了：{why}': 'Process exited: {why}',
  托管进程没起来: 'The managed process did not start',
  'PATH 前置 {dirs}': 'Prepend to PATH: {dirs}',
  'MCP 服务': 'MCP servers',
  '每轮对话注入；不支持每轮注入的 Agent 退回全局写入':
    'Injected each turn; agents without per-turn injection fall back to their global config',
  网页页面: 'Web pages',
  托管进程: 'Managed processes',
  // 插件对话类型（插件接口 23，ADR 0096）
  '这类对话固定用插件自带的角色，不能换': "This kind of chat always uses the plugin's own role and can't be switched",
  '「{name}」的对话要用它自带的角色，这个角色被删掉或停用了：到设置 →「插件」里关掉再打开「{name}」装回来':
    'Chats from \u201c{name}\u201d use its own role, which was deleted or disabled: turn \u201c{name}\u201d off and on again in Settings → Plugins to reinstall it',
  '没发出去：{error}': 'Not sent: {error}',
  新对话: 'New chat',
  // 加载得了、但有一块功能面板已经不支持的旧插件（shared/plugins/outdated.ts）
  '这个版本太旧：子对话的游戏测试要转给父对话跑，面板不再支持。先升级插件，新版直接在子对话里跑':
    'This version is too old: it hands game tests from child conversations to the parent, which the panel no longer supports. Upgrade the plugin first; newer versions run them in the child conversation',
}
