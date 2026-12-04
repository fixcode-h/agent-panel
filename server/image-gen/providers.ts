/**
 * 网页生图的提供方注册表（接口 + 注册表，用户 2026-12-02「ChatGPT 网页生图统一走 GPT 生图插件」）：
 * 能在外部服务上出图的插件（GPT 生图插件经它自己的浏览器扩展驱动 ChatGPT 网页）在这里登记，
 * 要出图的插件（UI 设计）按 id 取出来调，不 import 对方、也不各自再接一遍浏览器扩展。
 * 面板自带的浏览器扩展现在只管 Gemini（server/bridge.ts），ChatGPT 这条以 GPT 生图插件为准。
 *
 * 登记是进程内的：插件 activate 时 register，stop 时调返回的函数撤掉；面板不存盘。
 */

/** 一次出图请求 */
export interface ImageGenRequest {
  /** 发给模型的完整描述（调用方自己拼好的提示词，提供方原样发送） */
  prompt: string
  /** 同一描述要几张 */
  count: number
  /** 要透明背景：调用方的提示词里已要求纯绿底，提供方出图后把纯绿底抠掉（网页版做不出真透明） */
  chroma: boolean
  /** 参考图的本机绝对路径（png / jpg / webp），提供方作为附件上传；不支持的提供方忽略 */
  references?: string[]
  /** 谁在用（例如 ui-design:<设计 id>）：提供方按它区分对话归属、在自己的界面上显示 */
  owner?: string
  /**
   * 这张图的用途：concept（整屏原画）、parts（部件图 / 拆解图），其他不填。提供方可以按它分流，
   * 例如 GPT 生图按插件设置把原画、部件图交给 ChatGPT 的 Dot 出（用户 2026-12-04）；不认识的提供方忽略
   */
  purpose?: string
  /**
   * 接着在提供方的某个对话里出图（caps.conversation 的提供方才认），例如 UI 设计让拆解图和原画留在同一个 ChatGPT 对话里，
   * 画风连贯；不给就开新对话。值是之前 onConversation 交回来的那个
   */
  conversation?: string
  /** 这次用的对话（新开的或接着的）：调用方存下来，下次改图、补图时传回 conversation */
  onConversation?: (id: string) => void
  /** 一行进度说明 */
  onProgress?: (text: string) => void
  /** 每取到一张就先交一张（PNG）；全部交过的，返回值里可以不再带 */
  onImage?: (png: Buffer) => void
  signal?: AbortSignal
}

/** 在一张已有的图上改（局部意见、整体要求），出一张新图；原图不动 */
export interface ImageEditRequest {
  /** 要改的图的本机绝对路径 */
  image: string
  /** 整体修改要求 */
  instruction?: string
  /** 局部意见：x、y 是图上的相对坐标（0–1，左上角 0,0） */
  regions?: { x: number; y: number; note: string }[]
  /** 额外的参考图（本机绝对路径） */
  references?: string[]
  /** 原图所在的对话（见 ImageGenRequest.conversation）；不给就开新对话 */
  conversation?: string
  onConversation?: (id: string) => void
  chroma?: boolean
  owner?: string
  /** 见 ImageGenRequest.purpose */
  purpose?: string
  onProgress?: (text: string) => void
  onImage?: (png: Buffer) => void
  signal?: AbortSignal
}

/** 提供方支持哪些可选能力：调用方按它决定走哪条路，没有的不调 */
export interface ImageGenCaps {
  /** 收参考图（ImageGenRequest.references） */
  references?: boolean
  /** 能接着某个对话出图（ImageGenRequest.conversation / onConversation） */
  conversation?: boolean
  /** 有 edit：在原图上局部改 */
  edit?: boolean
}

/** 提供方此刻能不能用 */
export interface ImageGenProviderState {
  ready: boolean
  /** 给人看的一句：能用时说用的是什么，不能用时说缺什么、去哪弄 */
  detail: string
}

export interface ImageGenProvider {
  /** 全局唯一，建议用插件 id（gpt-image） */
  id: string
  /** 选择框里显示的名字 */
  name: string
  /** 登记它的插件 id：设置页、出错提示里说明「来自哪个插件」 */
  plugin?: string
  state: () => ImageGenProviderState
  /** 能不能同时出好几张（不同请求并发）；不能的调用方一张张来 */
  parallel?: boolean
  /** 可选能力；旧的提供方没有这一项，按都不支持处理（参考图例外：以前就在接口里，提供方自己忽略） */
  caps?: ImageGenCaps
  /** 返回还没经 onImage 交过的图（PNG） */
  generate: (req: ImageGenRequest) => Promise<Buffer[]>
  /** 在原图上改（caps.edit 为真时才有）；返回还没经 onImage 交过的图 */
  edit?: (req: ImageEditRequest) => Promise<Buffer[]>
}

const providers = new Map<string, ImageGenProvider>() // 模块状态：会话，跟着进程或插件一起没

/** 登记一个提供方；同 id 的后登记覆盖前一个（插件重启）。返回撤掉登记的函数 */
export function registerImageProvider(p: ImageGenProvider): () => void {
  providers.set(p.id, p)
  return () => {
    if (providers.get(p.id) === p) providers.delete(p.id)
  }
}

export const imageProvider = (id: string) => providers.get(id)

/** 登记着的提供方和它们此刻的状态（选择框用） */
export const imageProviders = () =>
  [...providers.values()].map((p) => {
    let st: ImageGenProviderState
    try {
      st = p.state()
    } catch (e) {
      st = { ready: false, detail: (e as Error).message }
    }
    return {
      id: p.id,
      name: p.name,
      plugin: p.plugin,
      parallel: !!p.parallel,
      caps: { ...p.caps, edit: !!p.caps?.edit && !!p.edit },
      ...st,
    }
  })
