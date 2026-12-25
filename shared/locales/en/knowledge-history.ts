/** 英文词典的一部分（知识 →「从以前的对话里找」），键是中文原文 */
export const EN_KNOWLEDGE_HISTORY: Record<string, string> = {
  // 入口、页头
  从以前的对话里找: 'Find in past conversations',
  '看你以前纠正过 Agent 的地方，由你勾哪些记下来':
    'Go through the places where you corrected an agent and pick which ones to keep',
  '看你以前在这个项目的对话里说过的话，挑出你纠正过 Agent 的地方，由你勾哪些记下来，下次不用再说一遍。':
    'Reads what you said in past conversations of this project and picks out where you corrected an agent. You choose what to keep, so you do not have to say it again.',
  '看过 {n} 个对话，找到 {m} 处你纠正过 Agent 的地方。':
    'Read {n} {n|conversation|conversations} and found {m} {m|place|places} where you corrected an agent. ',
  '一共花了约 {money}。': 'About {money} spent so far. ',
  '用的是 {by}，内容只发给这个模型。': 'Read with {by}; the content only goes to this model.',
  '接着找用 {by}，内容只发给这个模型。': 'Continuing uses {by}; the content only goes to this model.',
  '接着找用 {by} 登录的账号，算在它的额度里。':
    'Continuing uses the account signed in to {by} and counts toward its quota.',
  '再往前找 {n} 个': 'Read {n} more',
  '（约 {money}）': ' (about {money})',
  '记下选中的 {n} 条': 'Keep the {n} selected',
  '记下了 {n} 条，之后的对话就会用上': 'Kept {n}. Conversations from now on will use them',
  '还有 {n} 条没看过，已经展开，看完再点「记下」':
    '{n} selected {n|item was|items were} still folded. They are open now; read them, then click Keep again',
  '有没保存的修改，先保存再找': 'You have unsaved changes. Save them first',
  '勾上的里有 {n} 条在新对话开头放不下，Agent 看不到：没写管哪些文件、命令的只能在那里提醒。点「改」写上，或者记下后到教训里把最要紧的置顶。':
    '{n} of the selected will not fit at the start of a new conversation, so the agent will not see them: without files or commands that is the only place they can appear. Click Edit to add some, or keep them and pin the most important ones under Lessons.',

  // 还没找过
  还没有可以看的对话: 'No conversations to read yet',
  '在这个项目里和 Agent 聊过以后再来；还在跑的对话等它停下来再看。':
    'Come back after you have talked to an agent in this project. Conversations that are still running are read once they stop.',
  '看最近 {n} 个对话': 'Read the latest {n} {n|conversation|conversations}',
  '用 {by}，大约花 {money}。': 'Uses {by}, costs about {money}. ',
  '用 {by} 登录的账号，算在它的额度里。': 'Uses the account signed in to {by} and counts toward its quota. ',
  '用 {by}。': 'Uses {by}. ',
  '你说过的话和 Agent 改了哪些文件会发给这个模型，不发给别处；找到的先列出来，你勾了才记。':
    'What you said and which files the agent changed are sent to this model and nowhere else. Everything found is listed first; nothing is kept until you select it.',
  '上次有 {n} 个对话没看成': '{n} {n|conversation|conversations} could not be read last time',
  开始找: 'Start',
  换个模型: 'Change model',

  // 正在找
  看以前的对话: 'Reading past conversations',
  '合并重复的、对照已有的规则': 'Merging duplicates and checking existing rules',
  停止找: 'Stop reading',
  '停下来，已经找到的留着，之后可以接着找': 'Stop here. What was found stays, and you can continue later',
  '已经找到 {n} 处。可以离开这一页，它在后台接着找，找完回来勾。':
    'Found {n} so far. You can leave this page: it keeps going in the background, come back to pick when it is done.',
  '从以前的对话里找教训 · {project}': 'Find lessons in past conversations · {project}',
  '「{title}」没看成：{error}': 'Could not read "{title}": {error}',
  '「{title}」找到 {n} 处': 'Found {n} in "{title}"',
  '「{title}」写得太多，后面 {n} 处没收': 'Too much came back for "{title}"; the last {n} were left out',
  '这家供应商的并发名额占满了，在排队': 'This provider has no free slots, waiting in line',
  '看了 {n} 个对话，新找到 {m} 处': 'Read {n} {n|conversation|conversations}, found {m} new',

  // 没做完、没做成
  '已经在找了，等这一次找完': 'Already looking, wait for this run to finish',
  '正在记，等记完再找': 'Still keeping the selected items, wait for that to finish',
  '没看成的这几个对话还在跑，等它们停下来再看':
    'The conversations that could not be read are still running, try again once they stop',
  没有还没看过的对话了: 'There are no conversations left to read',
  '正在找，等找完再记': 'Still looking, keep them once it is done',
  '正在找，等找完再改': 'Still looking, edit once it is done',
  '已经在记了，等这一次记完': 'Already keeping them, wait for that to finish',
  '正在记，等记完再改': 'Still keeping the selected items, edit once that is done',
  勾上的这几条已经记过或去掉了: 'The selected items were already kept or removed',
  这一条已经不在了: 'This item no longer exists',
  '这一条已经记下了，到教训里改': 'This item was already kept, edit it under Lessons',
  '模型的回答读不懂：{error}': 'Could not make sense of the model reply: {error}',
  模型写的原话编号都对不上: 'none of the quote numbers it gave match',
  '里面像是有密钥，先点「改」去掉再记': 'This looks like it contains a key. Click Edit and remove it first',
  '现在没法接着找：{why}': 'Cannot continue right now: {why}',
  '看了 {done} / {total} 个就停了：{why}': 'Stopped after {done} / {total}: {why}',
  '你停下来了，看了 {done} / {total} 个。': 'You stopped it after {done} / {total}.',
  '{n} 个对话没看成：{list}': '{n} {n|conversation|conversations} could not be read: {list}',
  再看一次: 'Try again',
  '有些还没合并重复的，也没和说明文件、技能对过。':
    'Some items have not been merged or checked against your instruction files and skills. ',
  '这些文件已经不在项目里了，默认不选；要记先点「改」，换成现在的文件':
    'These files are no longer in the project, so it is unticked. To keep it, click Edit and point it at the current files',
  '跑 {list} 前': 'Before {list}',
  '上次没做成：{why}': 'Last attempt failed: {why}',
  合并一次: 'Merge now',
  '{n} 条没记下：{list}': '{n} not kept: {list}',

  // 分组
  '看过的对话里没有找到你纠正 Agent 的地方。': 'No corrections found in the conversations read so far.',
  可以记成教训: 'Can be kept as lessons',
  可以记成经验: 'Can be kept as experience',
  '{n} 处，东西在哪、怎么跑这类': '{n}: where things are, how to run them',
  技能或说明里已经写了: 'Already in a skill or instruction file',
  '{n} 处，不用再记': '{n}, no need to keep them again',
  是面板或工具的问题: 'Problems of the panel or a tool',
  '{n} 处，记教训管不住': '{n}, a lesson will not fix them',
  '只管那一次的 {n} 处，没记': '{n} that only applied that one time, not kept',
  '已经记下 {n} 条，占找到的能记的 {p}%': 'Kept {n}, {p}% of what could be kept',
  '你说记错了的 {n} 处': '{n} you marked as wrong',
  '还有 {n} 处': '{n} more',
  '还有 {n} 处，其中 {m} 处已勾上': '{n} more, {m} of them selected',

  // 一条
  '在「{title}」里说的，点开看那次对话': 'Said in "{title}", click to open that conversation',
  点开看那次对话: 'Click to open that conversation',
  只看最近一次: 'Show the latest only',
  '你说过 {n} 次': 'You said it {n} {n|time|times}',
  '模型说它只管 {list}，可那次对话里没出现过，默认不选；要记先点「改」写对改哪些文件时提醒':
    'The model says it only covers {list}, but none of that appears in the conversation, so this is not selected by default. To keep it, click Edit and set which files it covers',
  '你 {day} 又说「{text}」，两句相反，默认不选':
    'On {day} you said "{text}", which is the opposite, so this is not selected by default',
  '{where}里写的正好相反，默认不选；要记的话把那边一起改掉：「{text}」':
    '{where} says the opposite, so this is not selected by default. If you keep it, change that text too: "{text}"',
  改: 'Edit',
  记错了: 'Wrong',
  '不是这个意思，或者不想记：从这里拿掉，下次再找到也不列出来':
    'Not what you meant, or not worth keeping: removes it from here, and it will not be listed again',
  '来自{who}': 'From {who}',
  看是哪几次: 'Show when',
  看原话: 'Show quote',
  去改面板: 'Fix the panel',
  '{where}里写的是：{text}': '{where} says: {text}',
  '挪到上面「可以记成教训」里': 'Move it up to "Can be kept as lessons"',
  还是记成教训: 'Keep as a lesson anyway',

  // 写着的规矩是哪儿来的
  '{name} 技能': '{name} skill',
  已有的教训: 'Existing lessons',
  全局教训: 'Global lessons',

  // 什么时候提醒
  '查「{list}」时给': 'Given when looking up {list}',
  查到时给: 'Given when it matches a lookup',
  '改 {list} 时提醒': 'Reminds when editing {list}',
  '跑 {list} 前提醒': 'Reminds before running {list}',
  每个新对话开头提醒: 'Given at the start of every new conversation',
  '，只管这一处': ', only for this place',

  // 改一条
  改这条经验: 'Edit this experience',
  改这条教训: 'Edit this lesson',
  一句话写清以后该怎么做: 'One sentence on what to do from now on',
  改哪些文件时提醒: 'Remind when editing',
  '相对项目根，逗号分隔': 'Relative to the project root, comma-separated',
  '相对项目根，可以写到目录，逗号分隔；和下面的命令都空着时，每个新对话开头提醒':
    'Relative to the project root, folders allowed, comma-separated. With no files and no commands below, it is given at the start of every new conversation',
  跑哪些命令前提醒: 'Remind before running',
  '只在跑某个命令时才用得上的才写，写到子命令（git commit，不是 git），逗号分隔':
    'Only for rules that matter when a command runs. Include the subcommand (git commit, not git), comma-separated',
  '命令最多 {n} 个': 'At most {n} commands',
  '「{text}…」太长了，每个不超过 {n} 字': '"{text}…" is too long, {n} characters at most each',
}
