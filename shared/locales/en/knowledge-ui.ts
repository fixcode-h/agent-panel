/** 英文词典的一部分（项目设置的「候选」「提炼」页、教训的触发与反馈字段），键是中文原文 */
export const EN_KNOWLEDGE_UI: Record<string, string> = {
  // 候选页
  已收下: 'Accepted',
  已忽略: 'Dismissed',
  候选: 'Candidates',
  '还没生效的教训和经验：命令失败后换了做法才成功时，面板会记下失败的命令、报错和改对的命令；同一个报错在另一个对话里再出现就自动转成教训。子对话和面板外的 Agent 记下的也先放在这里。收下就写进项目教训或经验，忽略就删掉。这里的改动直接保存。':
    'Lessons and experience that are not active yet: when a command fails and a different approach then succeeds, the panel records the failed command, the error and the fix; if the same error shows up again in another conversation, it becomes a lesson automatically. What sub-conversations and agents outside the panel record lands here too. Accept to add it to project lessons or experience, dismiss to delete it. Changes here are saved right away.',
  '现在没有候选。命令失败后换了做法才成功、或子对话、面板外的 Agent 记下教训和经验时，会出现在这里。':
    'No candidates yet. They appear here when a command fails and a different approach then succeeds, or when a sub-conversation or an agent outside the panel records a lesson or experience.',
  没配上的查询: 'Unmatched queries',
  'Agent 搜了、查了却没有经验对得上的说法。反复出现的说明值得补一条经验，可以到「提炼」页让 AI 补。':
    'Terms the agent searched or looked up with no matching experience. Ones that keep coming up are worth an experience entry; the Distill page can have AI add it.',
  '（还没写标题）': '(No title yet)',
  失败后改对: 'Fixed after a failure',
  子对话记录: 'From a sub-conversation',
  '对话记录（只在记下它的对话里生效）': 'Recorded in a conversation (active only there)',
  '出现在 {n} 个对话': 'Seen in {n} conversations',
  同一个报错在不止一个对话里出现过: 'The same error has shown up in more than one conversation',
  复发: 'Recurring',
  '报错：{text}': 'Error: {text}',
  忽略: 'Dismiss',
  收下为教训: 'Accept as lesson',
  收下为经验: 'Accept as experience',
  '{n} 次': '{n} {n|time|times}',
  // 提炼页
  面板改进建议: 'Panel improvement ideas',
  '从反复推送、反复被违反的条目里找出该由面板自己改进的地方，写成建议清单。':
    'Finds what the panel itself should improve from entries that keep getting pushed or violated, and writes them up as a list.',
  补没配上的查询: 'Fill unmatched queries',
  '看 Agent 搜了却没有经验对得上的说法，查清位置后补成经验。':
    'Looks at terms the agent searched with no matching experience, finds where they live and adds them as experience.',
  现在没有可提炼的条目: 'Nothing to distill right now',
  'AI 提炼': 'AI distill',
  提炼: 'Distill',
  '{n} 条可提炼': '{n} ready',
  开始: 'Start',
  // 教训的新字段
  错的做法: 'Wrong approach',
  '看到这样做时要停下；面板推送时跟在规则后面':
    'Stop when you see this; the panel appends it after the rule when pushing',
  '例如：直接在 Windows 上跑 npm run test:e2e': 'e.g. running npm run test:e2e directly on Windows',
  命令触发键: 'Command triggers',
  '跑这些命令之前推送这条（按开头几个词比），逗号分隔；说明里用反引号写的命令也会自动算上':
    'Push this before these commands run (compared by the first few words), comma-separated; commands in backticks in the note count too',
  报错触发: 'Error triggers',
  '面板记下的报错特征：同样的报错再出现时推送这条':
    'Error fingerprints the panel recorded: push this when the same error shows up again',
  提醒强度: 'Strength',
  '拦截：跑对得上的命令前直接拒绝，并告诉角色对的做法':
    'Block: refuse matching commands before they run and tell the agent the right approach',
  只在查询里: 'Lookup only',
  按触发推送: 'Push on trigger',
  拦截: 'Block',
  生效: 'Active',
  置顶: 'Pinned',
  '过时（推送降权）': 'Stale (pushed less)',
  '帮上 {n}': 'Helped {n}',
  '违反 {n}': 'Violated {n}',
  '漏推 {n}': 'Missed {n}',
  '帮上：推送后同样的命令一次就过；违反：推送了还是出现了记下的报错；漏推：报错对上了这条，事前却没推到':
    'Helped: the same command passed first time after the push. Violated: the recorded error still happened after the push. Missed: the error matched this lesson but it was not pushed beforehand',
  升级为拦截: 'Upgrade to block',
  标为过时: 'Mark stale',
  转成钩子: 'Turn into hook',
  '把这条教训的命令写成项目钩子，跑对得上的命令前拒绝':
    'Write this lesson’s commands as a project hook that refuses matching commands',
  改写知识: 'Rewrite knowledge',
  '推送后仍犯了 {n} 次': 'Still broken {n} times after being pushed',
  管的路径已经不在了: 'The paths it covers no longer exist',
  '{n} 天没用上': 'Unused for {n} days',
  '在 {n} 个对话里帮上过': 'Helped in {n} conversations',
  查项目知识: 'Look up project knowledge',
  记下项目知识: 'Record project knowledge',
  这条候选已经不在了: 'This candidate no longer exists',
  '第 {n} 行的 triggers 要写成 JSON 对象': 'triggers on line {n} must be a JSON object',
  教训和经验随仓库存: 'Store lessons and experience with the repo',
  '默认存进项目的文档目录（Git 项目是 docs/agent-knowledge/），随代码提交、团队都能看到。关掉后存在面板的数据目录里（~/.agent-panel/knowledge/<项目 id>/），不往仓库里写文件。切换后保存时，现有的教训和经验会写到新位置，原来那份不删。':
    "By default they are stored in the project's docs directory (docs/agent-knowledge/ for Git projects), committed with the code so the team can see them. Turn this off to keep them in the panel's data directory (~/.agent-panel/knowledge/<project id>/) without writing anything to your repo. When you switch and save, existing lessons and experience are written to the new place; the old copy is kept.",
  // 知识页「去处」（2026-11-28）
  返回去处: 'Back to destinations',
  '写进项目 AGENTS.md': 'Write into the project AGENTS.md',
  '写哪几条（{n}/{m}）': 'Which ones to write ({n}/{m})',
  拖动调整教训列表宽度: 'Drag to resize the lesson list',
  '{n}/{max} 条': '{n}/{max} rules',
  '{n}/{max} 字': '{n}/{max} chars',
  '写进去会超过上限：AGENTS.md 每次对话都读，先把旧条目打包成技能或转成钩子，或者少勾几条':
    'This would go over the limit: AGENTS.md is read in every conversation. Package older rules into a skill or turn them into hooks first, or pick fewer.',
  'AGENTS.md 的改动': 'Changes to AGENTS.md',
  '正在生成预览…': 'Building the preview…',
  至少勾一条教训: 'Pick at least one lesson',
  '只改项目根目录 AGENTS.md 里面板那一段；写好后这几条不再单条推':
    "Only the panel's section of AGENTS.md in the project root changes; once written, these lessons are no longer pushed one by one",
  '写入 AGENTS.md': 'Write AGENTS.md',
  '打包成技能：{label}': 'Package as a skill: {label}',
  看草稿: 'View draft',
  预览改动: 'Preview changes',
  可以停用: 'Can be retired',
  去教训页处理: 'Handle on the Lessons tab',
  去处: 'Destinations',
  '教训攒多了，按用得怎么样沉淀到更合适的地方：同一块攒了好几条的打包成项目技能，改到那块时一次推全；所有改动都适用、常帮上的才写进项目根目录的 AGENTS.md（每次对话都读，最贵，所以有上限）；推了还犯、错的做法是一条命令的转成钩子，跑之前直接拦。写好后原来的教训不再单条推，沉淀后又犯了可以恢复。':
    'As lessons pile up, settle them where they work best: several lessons about the same area become a project skill that is pushed in full when that area is touched; only rules that apply to every change and keep helping go into the AGENTS.md in the project root (read in every conversation, the most expensive place, so it has a limit); lessons that keep being broken where the wrong move is a command become hooks that stop it before it runs. Once settled, the original lessons are no longer pushed one by one; if they get broken again you can restore them.',
  'AGENTS.md 里面板那一段：{n}/{max} 条、{c}/{cmax} 字':
    'Panel section of AGENTS.md: {n}/{max} rules, {c}/{cmax} chars',
  '项目技能 {n} 个': '{n} project skill(s)',
  '现在没有要沉淀的教训：推得多、帮上过或推了还犯的教训会出现在这里':
    'Nothing to settle yet: lessons that are pushed often, have helped, or keep being broken show up here',
  已沉淀: 'Settled',
  '不再算进技能 / AGENTS.md，回到单条推送': 'Take it out of the skill / AGENTS.md and push it on its own again',
  恢复单条推送: 'Push on its own again',
  项目技能: 'Project skills',
  '{n} 条教训': '{n} lesson(s)',
  '让 Agent 分析推送效果不好的教训该怎么改进、没配上的查询该补哪些经验。每个动作会在这个项目里新开一个对话，只写建议和经验，不改代码。打包成技能、写进 AGENTS.md 在「去处」页。':
    'Have an agent work out how to improve lessons whose pushes are not working, and which experience to add for unmatched queries. Each action opens a new conversation in this project that only writes suggestions and experience, never code. Packaging skills and writing AGENTS.md live on the Destinations tab.',
  '已沉淀（不再单条推送）': 'Settled (no longer pushed on its own)',
  '（到「去处」页处理）': ' (handle it on the Destinations tab)',
  可以沉淀: 'Can be settled',
  '打包哪几条（{n}/{m}）': 'Which ones to package ({n}/{m})',
  什么时候推: 'When it is pushed',
  '改到：{list}': 'Editing: {list}',
  '跑：{list}': 'Running: {list}',
  '报错对上 {n} 种特征': 'Errors matching {n} fingerprint(s)',
  '对上任何一条就把整份技能推给 Agent，一个对话只推一次':
    'When any of these match, the whole skill is pushed to the agent, once per conversation',
  技能名: 'Skill name',
  '小写字母、数字和连字符；同名的会覆盖':
    'Lowercase letters, digits and hyphens; a skill with the same name is overwritten',
  '只能用小写字母、数字和连字符，2 到 48 个字': 'Use only lowercase letters, digits and hyphens, 2 to 48 characters',
  '写给 Agent 看的一句话': 'One sentence for the agent',
  '正在拼草稿…': 'Drafting…',
  '写到项目知识目录的 skills/ 下；写好后这几条不再单条推':
    "Written under skills/ in the project's knowledge folder; once written, these lessons are no longer pushed one by one",
  写入技能: 'Write skill',
  知识页签: 'Knowledge tabs',
  知识: 'Knowledge',
  沉淀去处小标: 'Destination badge',
  在教训上标出沉淀到哪: 'Show where a lesson was settled',
  标出沉淀后又犯了几次: 'Show how often it was broken after settling',
  '已沉淀 → 技能 {name}': 'Settled → skill {name}',
  '已沉淀 → 技能': 'Settled → skill',
  '已沉淀 → AGENTS.md': 'Settled → AGENTS.md',
  '已沉淀 → 钩子': 'Settled → hook',
  '又犯 {n} 次': 'broken {n} time(s) since',
  '有 {n} 条教训已经不在了，刷新后再试': '{n} lesson(s) no longer exist; refresh and try again',
  '推了还犯 {n} 次以上，错的做法是一条命令，能在跑之前直接拦下':
    'Broken {n}+ times after being pushed, and the wrong move is a command: it can be stopped before it runs',
  '{n} 条管同一块（{label}），合计推过 {p} 次：打包成技能，用到时一次给全':
    '{n} lessons about the same area ({label}), pushed {p} times in total: package them as a skill and push it in full when needed',
  '所有改动都适用、在 {n} 个以上对话里帮上过，凑不成技能：写进项目 AGENTS.md 常驻':
    'Applies to every change and has helped in {n}+ conversations, but does not fit a skill: keep it in the project AGENTS.md',
  '技能的名字、说明或正文不对': "The skill's name, description or body is invalid",
  '已写入技能 {name}（{file}）': 'Wrote skill {name} ({file})',
  '这个项目没有目录，写不了 AGENTS.md': 'This project has no folder, so AGENTS.md cannot be written',
  '写进去后面板那一段有 {n} 条、{c} 字，超过上限：先把旧条目打包成技能或转成钩子':
    'The panel section would have {n} rules and {c} chars, over the limit: package older rules into a skill or turn them into hooks first',
  '已写进项目根目录的 AGENTS.md（{n} 条）': 'Wrote into AGENTS.md in the project root ({n} rule(s))',
  已恢复单条推送: 'It is pushed on its own again',
  '第 {n} 行的 promotedTo 要写成 JSON 对象': 'promotedTo on line {n} must be a JSON object',
}
