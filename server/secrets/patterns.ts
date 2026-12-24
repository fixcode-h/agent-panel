/**
 * 内容本身就像真实密钥的写法：和仓库的 secret-check 同一类前缀。钩子脚本的保存检查、工具守卫、令牌遮盖共用。
 * 单独成一个不带依赖的文件：起进程、记日志这些最底层的模块也要遮令牌，从钩子那边取会把 CLI 定义整个带进来
 */
export const SECRET_RES = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bhf_[A-Za-z0-9]{20,}/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/i,
]
