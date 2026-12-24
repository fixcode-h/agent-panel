/** 英文词典的一部分，键是中文原文：设置的「模型」「Agent（CLI）」两页、各处的模型选择器（web/src/components/settings/model、ui/model-picker） */
export const EN_MODEL_PAGE: Record<string, string> = {
  // 供应商
  '加一家供应商，确认三档模型，就能开始用。用哪个 Agent 跑会自动配好。':
    'Add a provider, confirm the three model tiers, and you are ready to go. The agent that runs them is set up automatically.',
  '第 {n} 步': 'Step {n}',
  '填密钥，读出能用的模型': 'enter a key and load its models',
  加供应商: 'Add provider',
  '从本机识别到 {n} 个': '{n} found on this machine',
  '由 {cli} 跑': 'runs on {cli}',
  '没有能跑它的 Agent': 'no agent can run it',
  '收起 {name}': 'Collapse {name}',
  '绑着它的 Agent': 'Agents bound to it',
  '删除供应商「{name}」？': 'Remove the provider “{name}”?',
  '这些地方在用它，删掉以后会标红，要重新选模型：':
    'It is used in these places. They will be marked red after removal and need a new model:',
  '接口地址、密钥和模型列表都会删掉，没有角色和对话设置在用它。':
    'Its endpoint, key, and model list will be deleted. No role or conversation setting uses it.',
  '第 {n} 个备用': 'Fallback {n}',
  '密钥解不开了，请重新填': 'The key cannot be decrypted. Enter it again',
  还没填密钥: 'No key yet',
  密钥不对: 'Wrong key',
  可用: 'Available',
  没测过: 'Not tested',
  余额: 'Balance',
  // 加供应商
  选一家供应商: 'Choose a provider',
  '自定义接口…': 'Custom endpoint…',
  先不加: 'Not now',
  '连接 {name}': 'Connect {name}',
  供应商名称: 'Provider name',
  接口协议: 'API protocol',
  接口地址: 'Endpoint',
  '接口在本机，一般不用填密钥': 'The endpoint is on this machine, so a key is usually not needed',
  '正在连接…': 'Connecting…',
  连接并读出模型: 'Connect and load models',
  '先存下来，以后再试': 'Save it and try again later',
  '它的模型会交给 {cli} 跑，以后能改': 'Its models will run on {cli}. You can change this later',
  '能用这种协议的 Agent': 'an agent that supports this protocol',
  '连上了，但没有读到模型。先存下来，再到「编辑」里手动填模型名':
    'Connected, but no models were found. Save it, then enter model names manually under Edit',
  加进来: 'Add',
  '已加到供应商：{name}': 'Added to providers: {name}',
  // 确认三档
  '{name} 连上了，读到 {n} 个模型': '{name} is connected, {n} models found',
  '{name} 加好了': '{name} added',
  '按模型目录给三档各选了一个，不合适就改：':
    'One model was picked for each tier from the model catalog. Change any that do not fit:',
  '{tier}档用的模型': 'Model for the {tier} tier',
  '没有{tier}档，用{from}档的补': 'No {tier} tier, use the {from} tier instead',
  先空着: 'Leave empty',
  用这三档: 'Use these tiers',
  不换了: 'Keep current',
  先不设: 'Skip for now',
  '现在的三档没有动：{tiers}': 'Your current tiers are unchanged: {tiers}',
  把三档换成这家: 'Switch the tiers to this provider',
  // 编辑供应商
  '接口地址、并发': 'Endpoints and concurrency',
  '用哪个 Agent 跑': 'Agent that runs it',
  '自动（{cli}）': 'Automatic ({cli})',
  '勾上这家支持的协议，密钥共用一个；读模型列表、测试连接用勾选的第一种。':
    'Check the protocols this provider supports; they share one key. Loading models and testing the connection use the first one checked.',
  删除这家供应商: 'Remove this provider',
  // 三档模型
  '高、中、低各用哪个': 'which model each tier uses',
  高档: 'High tier',
  中档: 'Medium tier',
  低档: 'Low tier',
  '{tier}档的思考强度': 'Effort for the {tier} tier',
  '先加一家供应商，这里会按它的模型预选好三档。':
    'Add a provider first. The three tiers will be preselected from its models.',
  '用 {cli} 的账号登录': 'Use the {cli} account',
  没选模型时用: 'When no model is chosen',
  角色和对话都没选模型时用它: 'Used when neither the role nor the conversation picks a model',
  '角色可以只选档位：执行时换成这里对应的模型和思考强度，改这里所有选了档位的角色一起换。点名用某个 Agent 的角色和对话不看这里，用那个 Agent 自己的三档。':
    'Roles can pick just a tier: at run time it becomes the model and effort set here, so changing it here updates every role that uses a tier. Roles and conversations pinned to an agent ignore this and use that agent’s own tiers.',
  '清空这里的三档，角色和对话回到用默认 Agent 自己的设置':
    'Clear these tiers. Roles and conversations go back to the default agent’s own settings',
  '不用这里的三档，跟随默认 Agent': 'Stop using these tiers, follow the default agent',
  '现在跟随默认 Agent 自己的三档（{name}）。': 'Following the default agent’s own tiers ({name}).',
  改成在这里选: 'Choose here instead',
  '现在用的是：{model}': 'Currently: {model}',
  'AI 补全、检查新模型、单价 · 共 {n} 个模型': 'AI completion, new model checks, prices · {n} models',
  // 模型选择器
  选一个模型: 'Choose a model',
  '正在读账号能用的模型…': 'Loading the models your accounts can use…',
  '用{tier}档的': 'uses the {tier} tier',
  现在用的: 'In use',
  不会问你: 'does not ask',
  供应商已删除: 'provider removed',
  模型已去掉: 'model removed',
  用不了这家: 'cannot use this provider',
  '{cli} 停用了': '{cli} is disabled',
  '没装 {cli}': '{cli} is not installed',
  // Agent（CLI）
  'Agent（CLI）': 'Agents (CLI)',
  总览: 'Overview',
  '本机的 Agent': 'Agents on this machine',
  没有供应商时: 'Without providers',
  '没设三档时，没点名 Agent 的角色和对话用它':
    'Used by roles and conversations that do not name an agent, when no tiers are set',
  '「模型」页设了三档，就按三档选供应商和 Agent，这里不生效。没设三档时，角色和对话没指定 Agent 就用这里的，高、中、低档换成它自己的三档。':
    'When tiers are set on the Model page, they decide the provider and the agent, and this has no effect. Without them, roles and conversations that do not name an agent use this one, and the high, medium, and low tiers become its own.',
  '点名用它时走 {api}': 'Uses {api} when named',
  还没选供应商: 'No provider chosen',
  账号已登录: 'Signed in',
  账号没登录: 'Not signed in',
  '点名用这个 Agent 时走哪家': 'Where it runs when this agent is named',
  '用「模型」页里的一家供应商。密钥在面板启动 Agent 时用环境变量带过去，不写进 Agent 的配置文件；模型下拉优先从 Agent 读取。':
    'Uses a provider from the Model page. The key is passed as an environment variable when the panel starts the agent and is not written to its config files. The model list is read from the agent first.',
  '浏览器登录的账号，可存几个随时切换。': 'Accounts signed in through the browser. Save several and switch any time.',
  '还没有填模型，去「模型」页里添加': 'No models yet. Add some on the Model page',
  '还没有适用的供应商：到「模型」页加一家 {protocols} 协议的':
    'No suitable provider yet: add one that supports {protocols} on the Model page',
  '只对点名用它的角色和对话有效，平时按「模型」页的三档。':
    'Applies only to roles and conversations that name this agent. Otherwise the tiers on the Model page are used.',
  '还没定三档。按 {name} 的模型预选好，看一眼就能用。':
    'No tiers yet. Pick them from {name}’s models, take a look, and you are ready.',
  预选三档: 'Pick tiers',
  // 角色、对话、工作流里的模型选择
  现在跑不起来: 'Cannot run right now',
  能跑起来: 'Ready to run',
  '按「模型」页的三档选模型': 'Model comes from the tiers on the Model page',
  留空会使用默认模型: 'Leave empty to use the default model',
  现在由谁跑: 'Currently runs on',
  '现在是 {label}，由 {cli} 跑': 'Currently {label}, runs on {cli}',
  '固定用某个 Agent、额外参数': 'Pin an agent, extra arguments',
  '按模型自动选（现在是 {cli}）': 'Automatic by model (now {cli})',
  '一般不用选：选了模型就知道由谁跑。固定以后三档用这个 Agent 自己的设置，不看「模型」页。':
    'Usually not needed: the model decides which agent runs it. Once pinned, tiers come from this agent’s own settings instead of the Model page.',
  '追加给 {cli} 的参数，用空格分隔，含空格的值用引号包住。对话里换成别的 Agent 跑时不带。':
    'Extra arguments for {cli}, separated by spaces; quote values that contain spaces. Not passed when a conversation runs on another agent.',
  '由谁跑看这一档选的模型，在设置的「模型」页改':
    'The agent follows the model chosen for this tier. Change it on the Model page in Settings',
  '用设置里「模型」页的这一档，思考强度也用档位的。没改过时跟着角色的档位。':
    'Uses this tier from the Model page in Settings, including its thinking effort. Follows the role’s tier until you change it.',
  '现在按「模型」页的三档走，换它不影响没点名 Agent 的角色和对话。':
    'Tiers from the Model page are in use, so changing this does not affect roles and conversations without a pinned agent.',
  '在这里切换只影响点名用 {cli} 的角色和对话，其余的按「模型」页的三档走。':
    'Switching here only affects roles and conversations pinned to {cli}. Everything else follows the tiers on the Model page.',
  对话用的模型: 'Conversation model',
  对话用的模型和思考强度: 'Model and thinking effort for this conversation',
  '对话用的模型和思考强度（默认跟随角色，随时能换）':
    'Model and thinking effort for this conversation (follows the role by default, change it any time)',
  '用 {cli} 跑': 'Run with {cli}',
  '用 {cli} 跑（自动）': 'Run with {cli} (automatic)',
  '用不了这家，换成它的默认模型': 'Cannot run this provider; switches to its default model',
  '一般不用管：选了模型，面板会配好能跑它的 Agent。换了 Agent，它跑不了的模型会回到它自己的默认。':
    'Usually leave this alone: the panel picks an agent that can run the model. If you switch to an agent that cannot run it, the model falls back to that agent’s default.',
  '回到默认的 {model}': 'Back to the default {model}',
  '原来是 {name}，出过问题，临时换到这个': 'Was {name}; it ran into a problem, so this one is used for now',
  '现在是 {model}，换成：': 'Now {model}. Switch to:',
  改用协调: 'Use Coordinator instead',
  '换成「{name}」了，之前的对话会带过去': 'Switched to “{name}”. The earlier conversation carries over',
  '点掉过的「模型弱一些」提醒': 'Dismissed “weaker model” hints',
  供应商的展开和上次测试结果: 'Expanded providers and their last test results',
}
