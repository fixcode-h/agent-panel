// 快速模式（更快的通道，用量消耗也更快）这一轮开不开：前端的闪电和服务端拼参数共用这一套规则。
// 开关本身是 CLI 设置里的 options.fast（和 Codex、Claude Code 自己的 /fast 一样跟着 CLI 走，不按对话分开存）

/** 这一轮能不能开：CLI 定义里有快速模式、账号登录、模型报了支持（模型列表还没读到时不拦，交给 CLI 自己判断） */
export function fastAvailable(o: {
  /** CLI 定义有没有快速模式（options 里有 fast 这一项） */
  defines: boolean
  /** 登录方式：api 时没有快速通道 */
  auth?: 'account' | 'api'
  /** 模型列表里这个模型的 fast；known=false 表示列表里没有这个模型或还没读到 */
  model?: { known: boolean; fast?: unknown }
}) {
  if (!o.defines || o.auth === 'api') return false
  return !o.model?.known || !!o.model.fast
}

/** 这一轮实际开不开：设置里开着、而且开得了 */
export const effectiveFast = (setting: unknown, available: boolean) => available && setting === true
