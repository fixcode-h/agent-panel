/** 英文词典的一部分，键是中文原文：面板工具给面板外的 Agent 用（对外入口、「外面能做什么」、开机自动启动，ADR 0114） */
export const EN_EXTERNAL: Record<string, string> = {
  // 会话的叫法（shared/external/ids.ts）
  '外面的 {cli}（{id}）': '{cli} outside the panel ({id})',

  // 面板自己的工具组和权限行（shared/mounts/panel-groups.ts）
  查和记项目教训: 'Look up and record project lessons',
  '动手前先查这个项目踩过的坑和做法；新踩的坑记下来，你确认后才对所有对话生效':
    'Check known pitfalls and practices of this project before starting. New lessons are recorded and apply to every conversation only after you confirm them',
  '列出、运行你在面板里存好的自建工具；新建和修改还是在面板里做':
    'List and run the custom tools you saved in the panel. Creating and editing them still happens in the panel',
  'P4 改动归类': 'Sort P4 changes',
  '把这次改的文件按类型分进几个 changelist': 'Split the files changed this time into changelists by type',
  '查教训和经验、看自建工具': 'Look up lessons and experience, view custom tools',
  编译项目: 'Build the project',
  '不开 VS，按项目设置里的编译步骤编译；和面板对话的编译排同一个队':
    'Build with the steps in project settings, without opening VS. Shares one queue with builds from panel conversations',
  '记教训、归类 P4 改动、编译项目': 'Record lessons, sort P4 changes, build the project',
  '教训先进待确认，你点了才生效': 'Lessons wait for your confirmation before they take effect',
  运行自建工具: 'Run custom tools',
  '工具自己设了运行前要确认的，照样先问': 'Tools set to confirm before running still ask first',

  // 「外面能做什么」（web/src/components/settings/mounts/PermTable.tsx）
  外面能做什么: 'What agents outside may do',
  '外面的 Agent 用上面勾着的工具时，每一类事是直接做、先问你，还是不许，几个 Agent 共用这一张表。它防的是误操作：能跑命令行的 Agent 绕得过去，真要限制它，用它自己的权限和沙箱。':
    "When an agent outside the panel uses the tools ticked above, choose for each kind of action whether it just goes ahead, asks you first, or isn't allowed. All agents share this table. It guards against mistakes: an agent that can run commands can get around it, so to really restrict one, use its own permissions and sandbox.",
  直接做: 'Go ahead',
  先问我: 'Ask me first',
  不许: 'Not allowed',
  '默认是「{level}」': 'Default: {level}',
  '要问的时候会在 {agents} 自己的窗口里弹，最多等 {n} 秒，没点就不执行。':
    'Questions pop up in the window of {agents} itself. After {n} seconds without an answer, nothing is done. ',
  '插件自己的页面给某个项目设得更严的（例如 UE 页的权限），按更严的来。':
    "If a plugin's own page is stricter for a project (such as the permissions on the UE page), the stricter setting applies.",
  这一项只能在面板的页面里改: "This can only be changed on the panel's own pages",

  // 开机自动启动面板（AutostartSwitch.tsx、server/autostart/）
  开机自动启动面板: 'Start the panel at login',
  '登录后在后台启动，不会弹出浏览器。删掉面板文件夹之前，先把它关掉。':
    'Starts in the background after you sign in, without opening a browser. Turn this off before deleting the panel folder.',
  '现在开机启动的是另一份面板：{path}。打开以后换成这一份。':
    'Another copy of the panel starts at login now: {path}. Turning this on switches to this copy.',
  '在「任务管理器 → 启动应用」里被禁用了，打开时会一起解除。':
    'It is disabled in Task Manager → Startup apps. Turning this on enables it again.',
  '已经作为系统服务开机启动，不用再开': 'Already starts at login as a system service, nothing to turn on',
  '这份面板是从源码运行的，装正式版才能开机启动':
    'This panel runs from source. Install a release build to start it at login',
  '在面板目录里运行 {cmd}，登录后就会自动在后台运行':
    'Run {cmd} in the panel folder, and it runs in the background after you sign in',
  '没找到启动程序：{file}': 'Launcher not found: {file}',
  '改不了开机启动项（{why}），可能被安全软件或公司的策略拦住了':
    "Couldn't change the startup entry ({why}). Security software or a company policy may be blocking it",
  没有响应: 'no response',
  '开机启动项写进去又没了，多半是被安全软件撤掉的':
    'The startup entry disappeared right after it was written, most likely removed by security software',

  // 项目知识 → 候选：面板外的会话记的（CandidatesPage.tsx）
  '{name} 记的，只在那次会话里生效': 'Recorded by {name}, active only in that session',
  '{name} 记的': 'Recorded by {name}',

  // 确认窗口和权限表的报错（server/external/ask.ts、perms.ts）
  'Agent 面板：{what}': 'Agent panel: {what}',
  '记一条项目教训「{title}」？': 'Record a project lesson "{title}"?',
  '记一条项目经验「{title}」？': 'Record a project tip "{title}"?',
  '{n} 秒内没点就不执行。': 'Without an answer in {n} seconds, nothing is done. ',
  '不想每次都问：面板 → 挂载到 Agent → 外面能做什么。':
    "Don't want to be asked every time? In the panel, open Mount to agents → What agents outside may do.",
  '没有这一行：{id}': 'No such row: {id}',
}
