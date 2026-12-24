import { t } from './i18n.ts'
import type { Alert, AlertKind } from './schema.ts'
import { isSpendOver } from './spend/cap.ts'

/**
 * 对话里每一类报错、警告的说明：标题（一行里显示的那句）、这是什么、怎么办。
 * 界面上警告行点开就是这三段加原始信息，用户不用读日志也看得出哪里错了、该做什么。
 * 新加一类报错时在 schema.ts 的 AlertKind 和这里各加一项
 */
export interface AlertInfo {
  title: string
  what: string
  fix: string
}

/**
 * 报错行里的原话是不是「选的模型用不了」（shared/providers/problem.ts 的 problemText）：这一轮还没发给模型就拦下了，
 * 说明不能写成「模型服务拒绝了」。不从 problem.ts 引：它带着 CLI 定义的 JSON，直接用 node 跑的脚本会加载不了这个文件
 */
const isRunProblem = (detail: string) =>
  /选的供应商已经删掉了|的模型列表里没有「|^没有能跑 .+ 的 Agent|接口协议对不上|provider you picked has been removed|no longer in the model list|^No agent can run|API protocols do not match/.test(
    detail,
  )

const INFO: Record<AlertKind, (detail?: string) => AlertInfo> = {
  network: () => ({
    title: t('网络错误'),
    what: t('连不上模型服务，或者连接中途断开了（超时、被代理或服务端断开）。'),
    fix: t(
      '检查网络和代理（Agent 设置里的环境变量，例如 HTTPS_PROXY）；面板会自动续接重试，仍然失败就点「继续执行」，或者换一个接口。',
    ),
  }),
  gateway: () => ({
    title: t('上游连接断开'),
    what: t(
      '上游网关或中转服务把连接断开了：返回 502/503/504，或者「Connection closed」「Response payload is not completed」。可能是中转服务到模型源不稳定、这次请求太久，也可能是请求接近上游上限被直接断开（同一个中转对超限也可能只回这个，不回「上下文超长」）；本地代理或网络中断也会有同样的报错。',
    ),
    fix: t(
      '反复出现先看这条前一步的上下文占用（接近模型窗口上限时把「自动压缩上下文」调到 70%，或者新开对话只带必要的内容）；再确认代理和中转服务的状态，最后才是换接口或模型、减少同时执行的任务。',
    ),
  }),
  rate_limit: () => ({
    title: t('被限流'),
    what: t('模型服务返回「请求太多」或「服务过载」（429、529、overloaded），这一轮的请求被拒绝或在排队重试。'),
    fix: t('等一两分钟再继续；经常出现就换一个模型或接口，或者减少同时执行的子对话。'),
  }),
  auth: () => ({
    title: t('登录或密钥失效'),
    what: t('Agent 没有登录、登录过期，或者 API 密钥无效（401、403）。'),
    fix: t('在终端里运行这个 Agent 按提示重新登录，或者到设置的「模型」页里检查密钥，然后点「继续执行」。'),
  }),
  quota: () => ({
    title: t('额度用完'),
    what: t('账号的余额或用量额度不够了（insufficient balance、quota、billing）。'),
    fix: t('到模型服务的后台充值或等额度恢复；也可以在输入框里换一个模型或接口接着做。'),
  }),
  context: () => ({
    title: t('上下文超长'),
    what: t('这次请求的内容超过了模型的上下文上限，模型拒绝处理。'),
    fix: t(
      '面板会丢掉旧会话、把对话裁剪后开新会话接着做（压缩请求本身也超长时走同一条路）；也可以新开一个对话只带必要的内容。',
    ),
  }),
  model: (detail) =>
    isRunProblem(detail ?? '')
      ? {
          title: t('选的模型用不了'),
          what: t('面板没有让这一轮开始：选的供应商删掉了、模型不在它的列表里，或者没有能跑它的 Agent。'),
          fix: t('在输入框里换一个模型再继续；是角色或工作流节点里选的，就到那里改。'),
        }
      : {
          title: t('模型请求被拒绝'),
          what: t('模型服务拒绝了这次请求：模型名不对、不支持这个参数，或者请求内容不合格式（400、404）。'),
          fix: t('看下面的原始信息确认是哪个参数；在输入框里换一个模型或思考强度后重试。'),
        },
  cli_missing: () => ({
    title: t('找不到 Agent'),
    what: t('面板找不到要用的 Agent 命令，或者它在设置里被停用了。'),
    fix: t('到设置里确认 Agent 已安装、命令路径正确并且已启用。'),
  }),
  cli_exit: () => ({
    title: t('Agent 执行失败'),
    what: t('Agent 没有正常完成这一轮：报了错，或者中途退出了（崩溃、配置错误）。'),
    fix: t('看下面的原始信息和 stderr；修好后点「继续执行」，也可以点「AI 处理」让 AI 帮你看。'),
  }),
  no_response: () => ({
    title: t('Agent 没有响应'),
    what: t(
      '消息已经交给 Agent，但它一直没有任何输出：多半是它向模型发的请求卡住了（网络、限流、服务没响应），也可能是 Agent 自己卡死了。',
    ),
    fix: t(
      '直接再发一条消息：面板会停掉卡住的 Agent，接着原来的会话重开，把没被处理的消息一起带上。也可以点停止后检查网络。',
    ),
  }),
  mcp_slow: () => ({
    title: t('MCP 服务没有响应'),
    what: t(
      '项目里配的 MCP 服务连不上或在限定时间内没有回应。有的 Agent 第一轮前会先等所有 MCP 握手，等到超时才开始，所以首字会慢；它连上之前这个对话用不了它的工具。',
    ),
    fix: t(
      '确认这个 MCP 服务在运行、没被别的工作占住（例如编辑器正在做耗时操作）；用不上它时可以从项目的 MCP 配置里去掉。Claude Code 第一轮最多等多久由设置里的环境变量 CLAUDE_CODE_MCP_STARTUP_WAIT_MS（毫秒）决定。',
    ),
  }),
  idle: () => ({
    title: t('长时间没有输出'),
    what: t('执行中的 Agent 很久没有任何输出，可能卡在登录、网络重连或交互式确认上。'),
    fix: t('再过同样长的时间还没有输出会自动停止；也可以现在点停止，检查网络和登录后再继续。'),
  }),
  timeout: () => ({
    title: t('超过时限'),
    what: t('这一步执行的时间超过了设置里的单步时限，被面板停掉了。'),
    fix: t('点「继续执行」接着做；经常超时就在设置里调大「单步时限」，或者把任务拆小。'),
  }),
  empty_turn: () => ({
    title: t('没有收到回复'),
    what: t(
      'CLI 报告这一轮结束了，但没有返回任何内容，也没调工具、没改文件，这条要求没有被处理。常见于网关吞了请求、带图的请求被拒。',
    ),
    fix: t('重发这条消息或点「继续执行」；反复出现就换一个模型，或检查网关和 CLI 的登录状态。'),
  }),
  retry: (detail) => retryInfo(detail ?? ''),
  delivery: () => ({
    title: t('消息没有送到'),
    what: t('面板没能把一条消息（后台命令的结果、子对话的上报、提问的回答）交给这个对话的 Agent。'),
    fix: t('消息已经记在对话里；发一条消息或点「继续执行」，Agent 下一轮会看到它。'),
  }),
  worktree: () => ({
    title: t('独立分支出错'),
    what: t('建立、恢复或删除独立分支（git worktree）时失败了。'),
    fix: t('看原始信息里 git 的报错（常见是目录被占用、有未提交的改动），处理后再继续。'),
  }),
  budget: (detail) =>
    isSpendOver(detail ?? '')
      ? {
          title: t('到全局花费上限了'),
          what: t('走供应商花的钱到了你设的全局上限，面板没有让这一轮开始。不是出错：用账号登录跑的不受影响。'),
          fix: t('到「设置 → 用量统计」调高上限，再点「继续执行」；也可以在输入框里换成用账号的模型接着做。'),
        }
      : {
          title: t('超过执行上限'),
          what: t('这次执行用掉的 token 或时长到了计划里设的上限，面板把它停下来了。不是出错：上限是你自己设的。'),
          fix: t('已经产出的内容都保留着。需要接着做就点「继续执行」（会重新计一份额度），或者把计划里的上限调大。'),
        },
  unfinished: (detail) =>
    detail?.startsWith(REJECT_LEAD)
      ? {
          title: t('诊断报告没通过核对'),
          what: t(
            '它交的诊断报告被面板的核对（字段上限、编号对不上、行号和原文对不上这类格式问题）退回了好几次，面板让它停下来等你。下面「原始信息」是最后一次退回的原文。',
          ),
          fix: t('发「继续」让它照退回原文逐条改好再交；如果是核对本身不合理（明明写对了还被退），把原文发给开发者。'),
        }
      : detail?.startsWith(BLOCKED_LEAD)
        ? {
            title: t('卡住了'),
            what: t('它说明了做不下去、需要你做什么（就是这一行写的），然后结束了这一轮。'),
            fix: t('按它说的补上信息或做完那一步，再发消息让它接着做；不认同就直接告诉它该怎么做。'),
          }
        : unfinishedInfo(),
  panel: (detail) =>
    detail?.startsWith(OLD_MESSAGES_LEAD)
      ? {
          title: t('对话是旧格式'),
          what: t(
            '这个对话是很早的版本存的（多半是以前导入的旧备份），那种格式这个版本已经读不了，所以看不到 Agent 的回复。全文没有丢，就是下面原始信息里的那个文件。',
          ),
          fix: t(
            '先别在这里发消息。装回 v0.29.295（GitHub Releases 里有），打开这个对话随便发一句，全文会转成新格式，再升级回来就能看到。',
          ),
        }
      : isPanelFault(detail)
        ? {
            title: t('可能是面板的问题'),
            what: t(
              '面板自己的工具（或插件带的工具）连着几次没调成：抛了异常、连不上、一直没回应，或者整批被 Agent 的程序拒掉。参数写错、按规则退回、编译和测试没过不算在里面。',
            ),
            fix: t(
              '点「导出对话」把文件发给开发者，里面有这几次调用的参数、报错和日志。着急用的话重启面板再试；只是插件的工具坏了，到设置 →「插件」看它的状态。',
            ),
          }
        : {
            title: t('面板出错'),
            what: t('面板自己在处理这个对话时出了错。'),
            fix: t('点「继续执行」重试；反复出现请把原始信息复制给开发者，或者点「AI 处理」。'),
          },
  review: () => ({
    title: t('验收没有通过'),
    what: t(
      '这个节点的验收流程连着几轮都判不通过，问题没有变少，面板按工作流设的验收轮数停下了。下面是最后一轮的意见。',
    ),
    fix: t(
      '看意见判断：点「继续执行」会带上这些意见重做这个节点；意见不合理就调整工作流里验收的说明或「验收最多轮数」。',
    ),
  }),
  plugin: () => ({
    title: t('插件出错'),
    what: t('开着的插件在这一轮出错或超时没有回应，它的工具这一轮没有挂上，对话照常进行但用不了这些工具。'),
    fix: t('看下面的原始信息；到设置 →「插件」看插件的状态和报错，处理好后再发一条消息就会重新挂上。'),
  }),
}

/** 计划没做完、面板推满了还停着（没说卡住的那种） */
const unfinishedInfo = (): AlertInfo => ({
  title: t('没做完就停下了'),
  what: t(
    '这一轮结束了，计划还没做完（或者动了手却没列计划），也没有在等任何结果。面板已经推它接着做了几次，它还是停在这里。常见于模型说完下一步要做什么就结束了这一轮。',
  ),
  fix: t('看一下计划和最后几条回复：要接着做就发「继续」或点「继续执行」；确实不用做了，让它把剩下的步骤标成跳过。'),
})

/** 停下警告的原始信息开头：按它分出「诊断报告被退回」「它说了卡住」两种说法（server/tasks/drive.ts 写） */
export const REJECT_LEAD = '面板最后一次退回：'
export const BLOCKED_LEAD = '它说的卡点：'
/** 打开只剩旧格式对话文件的对话时，那条说明的原始信息开头（server/tasks/messages-old.ts 写） */
export const OLD_MESSAGES_LEAD = '旧格式的对话文件：'

/** 面板工具连着没调成的那条，原始信息的开头（server/exec/panel-fault.ts 写）：界面按它多给一个导出对话的按钮 */
export const PANEL_FAULT_ALERT = '连着没调成的面板工具：'
export const isPanelFault = (detail = '') => detail.startsWith(PANEL_FAULT_ALERT)

export const alertInfo = (kind: AlertKind, detail = ''): AlertInfo => INFO[kind](detail)

/**
 * 重试还在进行时的说明：从原始报错里能看出原因就给那一条的具体下一步，看不出时给通用那句。
 * 只挑用户此刻能动手的几类（网关断开、限流、上下文接近上限）；认证、额度这些重试也解决不了，留给重试失败后的卡片
 */
function retryInfo(detail: string): AlertInfo {
  const cause = classifyError(detail)
  if (cause === 'gateway')
    return {
      title: t('正在重试'),
      what: t(
        '上游网关或中转服务把连接断开了（502/503/504、Connection closed）：可能是中转服务到模型源不稳定、这次请求太久，也可能是请求接近上游上限被直接断开；本地代理或网络中断也会有同样的报错。',
      ),
      fix: t(
        '先等它自己重试完；一直失败就看前一步的上下文占用（接近窗口上限时把「自动压缩上下文」调到 70%）、确认代理和中转状态；仍然失败再换接口或模型、减少同时执行的任务。',
      ),
    }
  if (cause === 'rate_limit')
    return {
      title: t('正在重试'),
      what: t('模型服务在限流或过载（429、529、overloaded），这一轮的请求被拒绝或在排队重试。'),
      fix: t('它会按间隔自动重试；频繁出现就换一个模型或接口，或者减少同时执行的子对话。'),
    }
  if (cause === 'context')
    return {
      title: t('正在重试'),
      what: t('这次请求的内容接近模型的上下文上限，模型或中转服务断开了它。'),
      fix: t('把设置里的「自动压缩上下文」调到 70%，或者新开一个对话只带必要的内容；一直重试多半恢复不了。'),
    }
  if (cause === 'network') return { ...INFO.network(), title: t('正在重试') }
  // CLI 只报了 unknown、没有状态码（Claude Code 的 api_retry 里 error_status 为空）：上游没给任何回应就断了，
  // 原来落到通用那句「一般会自己恢复」，用户看不出是什么问题（2026-11-02 诊断文件里连着三次）
  if (/[：:]\s*(unknown)?\s*$/i.test(detail.trim()))
    return {
      title: t('正在重试'),
      what: t('上游没有返回任何状态码就断开了：多半是网关或中转服务的连接中断、请求超时，流式输出中途断开也是这样。'),
      fix: t('先等它自己重试完；频繁出现就检查代理和中转服务的稳定性，或者换一个接口、模型。'),
    }
  return {
    title: t('正在重试'),
    what: t('Agent 向模型发的请求失败了，它正在自动重试。'),
    fix: t('一般会自己恢复，不用处理；反复重试失败时看原始信息里的原因。'),
  }
}

/**
 * 上游网关 / 中转服务把连接断开的样本：502/503/504、Connection closed、响应没传完。
 * 失败卡的说明和「自动续接」都按这一个口径判断（runner.ts 的网络断流判定也用它）
 */
const GATEWAY_ERROR =
  /\b50[234]\b|bad gateway|service unavailable|gateway time-?out|connection closed|response payload is not completed|upstream (?:connect )?(?:error|timeout|reset)|connection reset by peer/i

/** 是不是上游网关 / 中转把连接断了（区别于用户自己的网络或代理） */
export const isGatewayError = (text: string) => GATEWAY_ERROR.test(text)

/** 按报错的文字归类：CLI 报的错五花八门，按关键字认出最常见的几类 */
export function classifyError(text: string): AlertKind {
  const s = text.slice(0, 6000)
  if (
    /Please run \/login|Invalid API key|not logged in|log ?in (again|first)|authentication[_ ](error|failed)|token (has )?expired|\b401\b|Unauthorized|\b403\b|Forbidden|No API key found|登录.{0,6}(过期|失效)|未登录/i.test(
      s,
    )
  )
    return 'auth'
  // 账号的用量到头：Claude Code「You've hit your limit · resets 3pm」「usage limit reached|…」，Codex「You've hit your usage limit」。
  // 不认的话落到「执行失败」，到点自动继续、换备用都不会发生
  if (
    /insufficient[_ ](balance|quota|funds)|quota|billing|credit balance|(usage|session|weekly|5-hour) limit reached|hit your [\w -]{0,20}limit|余额不足|额度/i.test(
      s,
    )
  )
    return 'quota'
  if (
    /\b429\b|\b529\b|rate[_ ]?limit|too many requests|overloaded|concurrency limit|限流|过载|并发.{0,4}(超|上限)/i.test(
      s,
    )
  )
    return 'rate_limit'
  if (
    /context[_ ]length|context window|prompt is too long|maximum context|too many tokens|上下文.{0,6}(超|上限)/i.test(s)
  )
    return 'context'
  if (isGatewayError(s)) return 'gateway'
  if (
    /Connection error|APIConnectionError|Unable to connect|Stream connection failed|stream (disconnected|closed|error)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|timed? ?out|网络|连接(中断|失败|断开)/i.test(
      s,
    )
  )
    return 'network'
  if (/找不到命令|command not found|ENOENT|not recognized as an internal|被停用/i.test(s)) return 'cli_missing'
  if (/\b400\b|\b404\b|invalid[_ ]request|model.{0,30}(not found|does not exist|not supported)|未知的模型/i.test(s))
    return 'model'
  if (/worktree|独立分支/i.test(s)) return 'worktree'
  return 'cli_exit'
}

/** 一条报错或警告：kind 不写时按 detail 归类 */
export const makeAlert = (level: Alert['level'], detail: string, kind?: AlertKind): Alert => ({
  kind: kind ?? classifyError(detail),
  level,
  detail,
})
