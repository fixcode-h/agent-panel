/** 英文词典的一部分，键是中文原文：对话里的报错和警告（shared/alerts.ts、警告行） */
export const EN_ALERTS: Record<string, string> = {
  // 超过自己设的执行上限（AlertKind 的 budget）
  超过执行上限: 'Execution limit reached',
  '这次执行用掉的 token 或时长到了计划里设的上限，面板把它停下来了。不是出错：上限是你自己设的。':
    'The tokens or time used by this run reached the limit set on the plan, so the panel stopped it. This is not an error: the limit is yours.',
  '已经产出的内容都保留着。需要接着做就点「继续执行」（会重新计一份额度），或者把计划里的上限调大。':
    'Everything produced so far is kept. Click "Continue" to carry on with a fresh allowance, or raise the limit on the plan.',
  // 没做完就停下（AlertKind 的 unfinished）
  没做完就停下了: 'Stopped before finishing',
  '这一轮结束了，计划还没做完（或者动了手却没列计划），也没有在等任何结果。面板已经推它接着做了几次，它还是停在这里。常见于模型说完下一步要做什么就结束了这一轮。':
    'This turn ended with the plan unfinished (or work done without a plan), and nothing is being waited on. The panel already nudged it a few times and it still stopped here. This usually happens when the model announces its next step and then ends the turn.',
  '看一下计划和最后几条回复：要接着做就发「继续」或点「继续执行」；确实不用做了，让它把剩下的步骤标成跳过。':
    'Check the plan and the last few replies: send "continue" or click "Continue" to carry on; if the rest is not needed, ask it to mark the remaining steps as skipped.',
  '子对话{list}已经请你收尾，面板提醒了还没处理：发一条消息让它接着收尾，或者进子对话点「合并」':
    'Sub-chats {list} asked you to wrap them up and still have not been handled after reminders: send a message to continue, or open the sub-chat and click "Merge"',
  '计划才做了 {done}/{total}，面板不会再自动提醒它了：停在这里等你看一下':
    'The plan is only {done}/{total} done and the panel will not nudge it automatically again; it is waiting for you to take a look',
  // 警告行
  '原始信息：': 'Raw details:',
  点开看原因和怎么办: 'Open to see the cause and what to do',
  已恢复: 'Recovered',
  这是什么: 'What this means',
  怎么办: 'What to do',
  原始信息: 'Raw details',
  // 分类
  网络错误: 'Network error',
  '连不上模型服务，或者连接中途断开了（超时、被代理或服务端断开）。':
    "Couldn't reach the model service, or the connection dropped midway (timeout, or closed by a proxy or the server).",
  '检查网络和代理（Agent 设置里的环境变量，例如 HTTPS_PROXY）；面板会自动续接重试，仍然失败就点「继续执行」，或者换一个接口。':
    'Check your network and proxy (environment variables in the Agent settings, such as HTTPS_PROXY). The panel resumes and retries automatically; if it still fails, click Continue or switch to another API.',
  上游连接断开: 'Upstream connection dropped',
  '上游网关或中转服务把连接断开了：返回 502/503/504，或者「Connection closed」「Response payload is not completed」。可能是中转服务到模型源不稳定、这次请求太久，也可能是请求接近上游上限被直接断开（同一个中转对超限也可能只回这个，不回「上下文超长」）；本地代理或网络中断也会有同样的报错。':
    'The upstream gateway or relay service dropped the connection: it returned 502/503/504, or "Connection closed" / "Response payload is not completed". This can be an unstable relay path to the model, a request that took too long, or a request near the upstream limit being dropped (the same relay may answer this instead of "context too long"); a local proxy or network drop produces the same error.',
  '反复出现先看这条前一步的上下文占用（接近模型窗口上限时把「自动压缩上下文」调到 70%，或者新开对话只带必要的内容）；再确认代理和中转服务的状态，最后才是换接口或模型、减少同时执行的任务。':
    'If it keeps happening, first check the context usage of the previous step (when close to the model window, set "Auto-compact context" to 70% or start a new conversation with only what is needed), then check the proxy and relay status; only then switch API or model, or run fewer tasks at once.',
  被限流: 'Rate limited',
  '模型服务返回「请求太多」或「服务过载」（429、529、overloaded），这一轮的请求被拒绝或在排队重试。':
    'The model service answered "too many requests" or "overloaded" (429, 529). Requests in this turn were rejected or are being retried.',
  '等一两分钟再继续；经常出现就换一个模型或接口，或者减少同时执行的子对话。':
    'Wait a minute or two, then continue. If it keeps happening, switch models or APIs, or run fewer subconversations at once.',
  登录或密钥失效: 'Sign-in or key invalid',
  'Agent 没有登录、登录过期，或者 API 密钥无效（401、403）。':
    'The agent is not signed in, the sign-in expired, or the API key is invalid (401, 403).',
  '在终端里运行这个 Agent 按提示重新登录，或者到设置的「API 配置」里检查密钥，然后点「继续执行」。':
    'Run the agent in a terminal and sign in again, or check the key under Settings → API, then click Continue.',
  额度用完: 'Out of quota',
  '账号的余额或用量额度不够了（insufficient balance、quota、billing）。':
    'The account ran out of balance or usage quota (insufficient balance, quota, billing).',
  '到模型服务的后台充值或等额度恢复；也可以在输入框里换一个模型或接口接着做。':
    "Top up in the model service's console or wait for the quota to reset. You can also switch models or APIs in the input box and continue.",
  上下文超长: 'Context too long',
  '这次请求的内容超过了模型的上下文上限，模型拒绝处理。':
    "This request exceeded the model's context limit, so the model refused it.",
  '面板会丢掉旧会话、把对话裁剪后开新会话接着做（压缩请求本身也超长时走同一条路）；也可以新开一个对话只带必要的内容。':
    'The panel drops the old session and continues in a new one with the conversation trimmed down (a compact request that is itself too long takes the same path). You can also start a new conversation with only what is needed.',
  模型请求被拒绝: 'Model request rejected',
  '模型服务拒绝了这次请求：模型名不对、不支持这个参数，或者请求内容不合格式（400、404）。':
    'The model service rejected the request: wrong model name, an unsupported parameter, or a malformed request (400, 404).',
  '看下面的原始信息确认是哪个参数；在输入框里换一个模型或思考强度后重试。':
    'Check the raw details below to find the parameter, then switch the model or effort in the input box and retry.',
  '找不到 Agent': 'Agent not found',
  '面板找不到要用的 Agent 命令，或者它在设置里被停用了。':
    "The panel can't find the agent command, or the agent is disabled in Settings.",
  '到设置里确认 Agent 已安装、命令路径正确并且已启用。':
    'In Settings, make sure the agent is installed, its command path is correct, and it is enabled.',
  'Agent 执行失败': 'Agent failed',
  'Agent 没有正常完成这一轮：报了错，或者中途退出了（崩溃、配置错误）。':
    "The agent didn't finish this turn: it reported an error or exited midway (crash, bad configuration).",
  '看下面的原始信息和 stderr；修好后点「继续执行」，也可以点「AI 处理」让 AI 帮你看。':
    'Check the raw details and stderr below. After fixing it, click Continue, or click AI fix to have AI look at it.',
  'Agent 没有响应': 'Agent not responding',
  '消息已经交给 Agent，但它一直没有任何输出：多半是它向模型发的请求卡住了（网络、限流、服务没响应），也可能是 Agent 自己卡死了。':
    "The message reached the agent, but it hasn't produced any output. Most likely its request to the model is stuck (network, rate limit, unresponsive service), or the agent itself hung.",
  '直接再发一条消息：面板会停掉卡住的 Agent，接着原来的会话重开，把没被处理的消息一起带上。也可以点停止后检查网络。':
    'Just send another message: the panel stops the stuck agent, resumes the same session, and passes along the unhandled message. You can also click Stop and check your network.',
  长时间没有输出: 'No output for a long time',
  '执行中的 Agent 很久没有任何输出，可能卡在登录、网络重连或交互式确认上。':
    'The running agent has produced no output for a long time. It may be stuck on sign-in, a network reconnect, or an interactive prompt.',
  '再过同样长的时间还没有输出会自动停止；也可以现在点停止，检查网络和登录后再继续。':
    'If there is still no output after the same amount of time, it stops automatically. You can also click Stop now, check your network and sign-in, then continue.',
  超过时限: 'Time limit reached',
  '这一步执行的时间超过了设置里的单步时限，被面板停掉了。':
    'This step ran longer than the per-step time limit in Settings, so the panel stopped it.',
  '点「继续执行」接着做；经常超时就在设置里调大「单步时限」，或者把任务拆小。':
    'Click Continue to keep going. If it happens often, raise the per-step time limit in Settings or split the task.',
  没有收到回复: 'No reply received',
  'CLI 报告这一轮结束了，但没有返回任何内容，也没调工具、没改文件，这条要求没有被处理。常见于网关吞了请求、带图的请求被拒。':
    'The CLI reported the turn as finished but returned nothing, called no tools and changed no files, so the request was not handled. This usually means a gateway dropped the request or a request with an image was rejected.',
  '重发这条消息或点「继续执行」；反复出现就换一个模型，或检查网关和 CLI 的登录状态。':
    'Send the message again or click Continue. If it keeps happening, switch models or check the gateway and the CLI sign-in.',
  正在重试: 'Retrying',
  'Agent 向模型发的请求失败了，它正在自动重试。':
    "The agent's request to the model failed and it is retrying automatically.",
  '上游没有返回任何状态码就断开了：多半是网关或中转服务的连接中断、请求超时，流式输出中途断开也是这样。':
    'The upstream closed the connection without returning any status code: most likely the gateway or relay dropped the connection or the request timed out (a stream cut off midway looks the same).',
  '先等它自己重试完；频繁出现就检查代理和中转服务的稳定性，或者换一个接口、模型。':
    'Let it finish retrying first. If it happens often, check the stability of the proxy and relay, or switch to another API or model.',
  '一般会自己恢复，不用处理；反复重试失败时看原始信息里的原因。':
    'This usually recovers by itself. If retries keep failing, check the raw details for the cause.',
  '上游网关或中转服务把连接断开了（502/503/504、Connection closed）：可能是中转服务到模型源不稳定、这次请求太久，也可能是请求接近上游上限被直接断开；本地代理或网络中断也会有同样的报错。':
    'The upstream gateway or relay dropped the connection (502/503/504, Connection closed): it may be an unstable relay path to the model, a request that took too long, or a request near the upstream limit being dropped; a local proxy or network drop produces the same error.',
  '先等它自己重试完；一直失败就看前一步的上下文占用（接近窗口上限时把「自动压缩上下文」调到 70%）、确认代理和中转状态；仍然失败再换接口或模型、减少同时执行的任务。':
    'Let it finish retrying first. If it keeps failing, check the context usage of the previous step (when close to the window, set "Auto-compact context" to 70%) and check the proxy and relay status; if it still fails, switch API or model, or run fewer tasks at once.',
  '模型服务在限流或过载（429、529、overloaded），这一轮的请求被拒绝或在排队重试。':
    'The model service is rate limiting or overloaded (429, 529, overloaded); requests in this turn were rejected or are queued for retry.',
  '它会按间隔自动重试；频繁出现就换一个模型或接口，或者减少同时执行的子对话。':
    'It retries automatically with a delay; if this keeps happening, switch model or API, or run fewer subconversations at once.',
  '这次请求的内容接近模型的上下文上限，模型或中转服务断开了它。':
    "This request is close to the model's context limit, so the model or relay dropped it.",
  '把设置里的「自动压缩上下文」调到 70%，或者新开一个对话只带必要的内容；一直重试多半恢复不了。':
    'Set "Auto-compact context" in the settings to 70%, or start a new conversation with only what is needed. Retrying alone is unlikely to fix this.',
  消息没有送到: 'Message not delivered',
  '面板没能把一条消息（后台命令的结果、子对话的上报、提问的回答）交给这个对话的 Agent。':
    "The panel couldn't hand a message (a background command result, a subconversation report, an answer) to this conversation's agent.",
  '消息已经记在对话里；发一条消息或点「继续执行」，Agent 下一轮会看到它。':
    'The message is saved in the conversation. Send a message or click Continue and the agent will see it next turn.',
  独立分支出错: 'Separate branch error',
  '建立、恢复或删除独立分支（git worktree）时失败了。':
    'Creating, restoring, or deleting the separate branch (git worktree) failed.',
  '看原始信息里 git 的报错（常见是目录被占用、有未提交的改动），处理后再继续。':
    "Check git's error in the raw details (often a directory in use or uncommitted changes), fix it, then continue.",
  面板出错: 'Panel error',
  可能是面板的问题: 'May be a panel problem',
  导出对话: 'Export conversation',
  '连着没调成的面板工具：': 'Panel tools that kept failing: ',
  '面板自己的工具（或插件带的工具）连着几次没调成：抛了异常、连不上、一直没回应，或者整批被 Agent 的程序拒掉。参数写错、按规则退回、编译和测试没过不算在里面。':
    "The panel's own tool (or one from a plugin) failed several times in a row: it threw an error, couldn't be reached, never answered, or the agent program rejected the calls outright. Wrong arguments, calls sent back by a rule, and failed builds or tests are not counted.",
  '点「导出对话」把文件发给开发者，里面有这几次调用的参数、报错和日志。着急用的话重启面板再试；只是插件的工具坏了，到设置 →「插件」看它的状态。':
    "Click Export conversation and send the file to the developers; it contains the arguments, errors, and logs of these calls. If you're in a hurry, restart the panel and try again. If only a plugin tool is broken, check its status in Settings → Plugins.",
  '「{names}」连着 {n} 次没调成，已让 Agent 别再重试、换个办法或来问你':
    '{names} failed {n} times in a row. The agent was told to stop retrying and find another way or ask you',
  '「{names}」连着 {n} 次没调成；没能提醒到 Agent，它还在重试的话直接告诉它换个办法':
    "{names} failed {n} times in a row. The agent couldn't be reached; if it keeps retrying, tell it to find another way",
  对话是旧格式: 'Conversation in an old format',
  '这个对话是很早的版本存的（多半是以前导入的旧备份），那种格式这个版本已经读不了，所以看不到 Agent 的回复。全文没有丢，就是下面原始信息里的那个文件。':
    'This conversation was saved by a very old version (most likely it came from an old backup) in a format this version can no longer read, so the agent replies are missing. Nothing is lost: the full text is in the file shown under the raw details below.',
  '先别在这里发消息。装回 v0.29.295（GitHub Releases 里有），打开这个对话随便发一句，全文会转成新格式，再升级回来就能看到。':
    'Do not send messages here yet. Go back to v0.29.295 (available on GitHub Releases), open this conversation and send anything; that converts the full text to the new format. Then upgrade again to see it.',
  '面板自己在处理这个对话时出了错。': 'The panel itself hit an error while handling this conversation.',
  '点「继续执行」重试；反复出现请把原始信息复制给开发者，或者点「AI 处理」。':
    'Click Continue to retry. If it keeps happening, copy the raw details to the developers, or click AI fix.',
  // 面板写进对话的警告
  'Agent 没有响应，面板重启了它': 'The agent stopped responding, so the panel restarted it',
  '卡住了，已由新的子对话接手': 'Got stuck; a new sub-conversation took over',
  等前置子对话合回后自动开始: 'Starts automatically once the sub-conversations it waits for are merged back',
  '排在{list}之后：它们合回后面板自动开始，要改文件时从合回后的提交开独立分支。':
    'Queued after {list}: the panel starts it once they are merged back, and any separate branch is opened from the merged commit.',
  启动排在后面的子对话时出错: 'Couldn’t start the sub-conversation queued after the others',
  '子对话「{name}」所在的项目已经不存在': 'The project of sub-conversation “{name}” no longer exists',
  '已自动续接，从中断的地方继续了': 'Resumed automatically from where it stopped',
  '续接不上，已开新会话重新执行': 'Couldn’t resume; reran in a new session',
  '已自动重试，继续做完了': 'Retried automatically and it finished',
  '{s} 秒后有输出了，接着在处理': 'Output resumed after {s}s and it is working again',
  '等了 {s} 秒没收到响应头（首字节超时）': 'no response headers after {s}s (first-byte timeout)',
  '（之前 {s} 秒没有新的输出）': ' (no new output for {s}s before this)',
  '这个模型返回的思考内容 Claude Code 认不了，丢掉后重新请求（之后不再提示）；经常出现时把思考强度改成「关闭」能省掉这些重发':
    "Claude Code can't use this model's thinking output, so it discarded it and asked again (shown once); if this happens often, set reasoning effort to Off to skip these retries",
  '模型输出中途断了，Claude Code 丢掉没写完的这段、重新请求':
    'The model output broke off partway; Claude Code dropped the unfinished part and is requesting again',
  '{cli} {s} 秒没有新的输出。再过 {k} 秒还是没有，面板会停掉它、接回会话重试。':
    '{cli} has produced no new output for {s}s. If there is still none in another {k}s, the panel will stop it and retry in the same session.',
  '{cli} 连续 {s} 秒没有任何输出，面板停掉了这次调用':
    '{cli} produced no output for {s}s, so the panel stopped this call',
  '{cli} 收到消息 {s} 秒了还没有任何输出。直接再发一条消息，面板会停掉它、接回这个会话重新开始。':
    '{cli} received the message {s}s ago and has produced no output. Send another message and the panel will stop it and restart in the same session.',
  '{cli} 在 {s} 秒里没有任何输出（没有思考、正文或工具调用）。':
    '{cli} produced no output for {s}s (no thinking, text, or tool calls).',
  '{cli} 输出到一半停了，{s} 秒没有新的内容。直接再发一条消息，面板会停掉它、接回这个会话重新开始。':
    '{cli} stopped partway through its output and has produced nothing new for {s}s. Send another message and the panel will stop it and restart in the same session.',
  '{cli} 输出到一半后 {s} 秒没有新的输出（没有思考、正文或工具调用），模型的流可能断了。':
    '{cli} produced no new output for {s}s after stopping partway (no thinking, text, or tool calls); the model stream may have dropped.',
  '收到新消息时停掉了卡住的 Agent，接回会话重新开始':
    'On the new message, the panel stopped the stuck agent and restarted in the same session',
  '交给它的最后一条内容：': 'Last thing handed to it:',
  '最后一次输出在 {n} 分钟前': 'Last output was {n} min ago',
  '这条消息没能登记到父对话的计划里，做完后父对话可能收不到状态':
    "This message couldn't be added to the parent conversation's plan, so the parent may not get its status when it's done",
  '子对话的结果没能马上交给这个对话，已放进收件箱，下一轮会处理':
    "A subconversation's result couldn't be handed to this conversation right away. It is in the inbox for the next turn",
  执行这个子对话时出错: 'Error while running this subconversation',
  '子对话「{title}」卡住了，重启也没恢复（{why}），新开子对话接手也失败了':
    'Subconversation “{title}” got stuck and restarting it did not help ({why}); starting a new subconversation to take over also failed',
  '这个子对话卡住了，重启也没恢复（{why}），已新开子对话「{title}」接手':
    'This subconversation got stuck and restarting it did not help ({why}); a new subconversation “{title}” took over',
  '子对话「{old}」卡住了，重启也没恢复（{why}），已新开子对话「{title}」接手':
    'Subconversation “{old}” got stuck and restarting it did not help ({why}); a new subconversation “{title}” took over',
  '这个子对话卡住了，换新的子对话接手时出错':
    'This subconversation got stuck, and handing it over to a new subconversation failed',
  这个子对话没能开始执行: 'This subconversation could not start',
  收尾后没能接着处理排着的消息: 'Could not continue with the queued message after wrap-up',
  收尾子对话失败: 'Wrapping up the subconversation failed',
  父对话的编译结果没能交给这个对话: "The parent's build result couldn't be handed to this conversation",
  '后台命令的结果两次都没能交给 Agent，已经记在对话里，下一轮会处理':
    "The background command's result couldn't reach the agent after two tries. It is saved in the conversation for the next turn",
  后台命令的结果没能推回这个对话: "The background command's result couldn't be sent back to this conversation",
  '后台命令跑完了，但没能更新它那一行的结果': "The background command finished, but its row couldn't be updated",
  后台命令的提醒没能交给这个对话: "The background command's reminder couldn't be handed to this conversation",
  '一条消息没能马上交给这个对话，已放进收件箱':
    "A message couldn't be handed to this conversation right away. It is in the inbox",
  '对话完成了，但删除独立分支失败，分支和目录还留着':
    'The conversation finished, but deleting its separate branch failed. The branch and folder are still there',
  '这一轮结束后整理独立分支、上报父对话时出错':
    'Error while tidying the separate branch and reporting to the parent after this turn',
  收尾子对话后刷新计划失败: "The plan couldn't be refreshed after wrapping up the subconversation",
  这个对话的状态没能报给父对话: "This conversation's status couldn't be reported to the parent",
  '子对话等你决定，但没能开一轮来处理，问题在收件箱里':
    "A subconversation needs a decision, but a turn couldn't be started to handle it. The question is in the inbox",
  '子对话请你安排修复，但没能开一轮来处理，报错在收件箱里':
    "A subconversation asked you to arrange a fix, but a turn couldn't be started to handle it. The error is in the inbox",
  '子对话还在等你安排修复，面板提醒时没能开一轮来处理':
    "A subconversation is still waiting for you to arrange a fix, but the panel couldn't start a turn to remind you",
  '关掉「提问」后没能开一轮去回答子对话的问题':
    "After Ask was turned off, a turn couldn't be started to answer the subconversation's question",
  '提前启动 Agent 失败：发消息时会再启动一次，仍然失败会在这里报错':
    'Starting the agent ahead of time failed. It will start again when you send a message, and any failure will show here',
  // 项目里的 MCP 没有响应（AlertKind 的 mcp_slow，server/exec/mcp-probe.ts）
  'MCP 服务没有响应': 'MCP server not responding',
  '项目里配的 MCP 服务连不上或在限定时间内没有回应。有的 Agent 第一轮前会先等所有 MCP 握手，等到超时才开始，所以首字会慢；它连上之前这个对话用不了它的工具。':
    'An MCP server configured in this project could not be reached or did not answer in time. Some agents wait for every MCP handshake before the first turn and only start after it times out, so the first reply is slow; its tools are unavailable in this chat until it connects.',
  '确认这个 MCP 服务在运行、没被别的工作占住（例如编辑器正在做耗时操作）；用不上它时可以从项目的 MCP 配置里去掉。Claude Code 第一轮最多等多久由设置里的环境变量 CLAUDE_CODE_MCP_STARTUP_WAIT_MS（毫秒）决定。':
    'Make sure the MCP server is running and not busy with other work (for example an editor in the middle of a long operation); remove it from the project MCP config if you do not need it. How long Claude Code waits before the first turn is set by the environment variable CLAUDE_CODE_MCP_STARTUP_WAIT_MS (milliseconds) in settings.',
  '{s} 秒内没有回应': 'no answer within {s} s',
  '项目里的 MCP「{names}」没有响应：{cli} 可能要等它超时才开始这一轮，连上之前用不了它的工具。':
    'Project MCP "{names}" is not responding: {cli} may wait for it to time out before starting this turn, and its tools are unavailable until it connects.',
  '项目里的 MCP「{names}」没有响应：{cli} 第一轮最多等它 {s} 秒就先开始，连上之前用不了它的工具。':
    'Project MCP "{names}" is not responding: {cli} waits at most {s} s for it before starting the first turn, and its tools are unavailable until it connects.',
  // 插件出错（AlertKind 的 plugin，server/exec/plugin-run.ts、server/plugins/limit.ts）
  插件出错: 'Plugin error',
  '开着的插件在这一轮出错或超时没有回应，它的工具这一轮没有挂上，对话照常进行但用不了这些工具。':
    'An enabled plugin failed or timed out this turn, so its tools were not attached. The chat continues, but those tools are unavailable.',
  '看下面的原始信息；到设置 →「插件」看插件的状态和报错，处理好后再发一条消息就会重新挂上。':
    'Check the raw details below and the plugin status in Settings → Plugins. Once it is fixed, send another message and the tools will be attached again.',
  '插件「{names}」这一轮没有挂上工具，这个对话暂时用不了它们。':
    'Plugin "{names}" did not attach its tools this turn, so they are unavailable in this chat for now.',
  '插件的 {what} 超过 {s} 秒没有返回': 'Plugin {what} did not return within {s} s',
  // 诊断报告被核对退回太多次停下、它说了卡住（AlertKind 的 unfinished，按原始信息分）
  诊断报告没通过核对: 'Diagnosis report failed checks',
  '它交的诊断报告被面板的核对（字段上限、编号对不上、行号和原文对不上这类格式问题）退回了好几次，面板让它停下来等你。下面「原始信息」是最后一次退回的原文。':
    'The panel\'s checks rejected its diagnosis report several times (field limits, mismatched IDs, line numbers not matching the source and similar format issues), so the panel stopped it to wait for you. "Raw details" below is the last rejection, word for word.',
  '发「继续」让它照退回原文逐条改好再交；如果是核对本身不合理（明明写对了还被退），把原文发给开发者。':
    'Send "continue" so it fixes each point in the rejection and submits again. If the check itself looks wrong (rejected although it was right), send the text to the developers.',
  卡住了: 'Stuck',
  '它说明了做不下去、需要你做什么（就是这一行写的），然后结束了这一轮。':
    'It explained why it cannot go on and what it needs from you (the line above), then ended the turn.',
  '按它说的补上信息或做完那一步，再发消息让它接着做；不认同就直接告诉它该怎么做。':
    'Provide what it asked for or do that step, then send a message so it carries on. If you disagree, tell it what to do instead.',
  '诊断报告没通过面板核对，停下等你：{need}': 'Diagnosis report failed the panel checks; waiting for you: {need}',
  验收没有通过: 'Review did not pass',
  '这个节点的验收流程连着几轮都判不通过，问题没有变少，面板按工作流设的验收轮数停下了。下面是最后一轮的意见。':
    "This node's review failed several rounds in a row without the issues getting fewer, so the panel stopped at the workflow's review round limit. The last round's feedback is below.",
  '看意见判断：点「继续执行」会带上这些意见重做这个节点；意见不合理就调整工作流里验收的说明或「验收最多轮数」。':
    'Judge the feedback: Continue reruns this node with it; if the feedback is unreasonable, adjust the review instructions or "Max review rounds" in the workflow.',
  // 服务端有一处出错、面板没退出（server/runtime/faults.ts）
  '程序启动不了：{what}': "Couldn't start {what}",
  外部程序出错: 'An external program failed',
  '网络错误：{what}': 'Network error: {what}',
  '文件读写失败：{what}': "Couldn't read or write a file: {what}",
  文件读写失败: "Couldn't read or write a file",
  打开日志: 'Open logs',
  '（已出现 {n} 次）': ' ({n} times)',
  '{error}。面板和其他对话照常运行，详情在运行日志里。':
    '{error}. The panel and your other chats keep running; see the log for details.',
}
