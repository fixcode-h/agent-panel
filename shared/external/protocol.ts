/** 转接程序、钩子程序和面板 /api/external/* 之间的约定（ADR 0114）：地址、请求头、握手。只加不改，理由见 ./files.ts */

export const EXTERNAL_PATHS = {
  hello: '/api/external/hello',
  mcp: '/api/external/mcp',
  /** 自动保护的钩子，请求体见 ./hook.ts */
  hook: '/api/external/hook',
} as const

/** 当前目录，encodeURIComponent 过：请求头里放不了中文 */
export const CWD_HEADER = 'x-agent-panel-cwd'
/** CLI 的会话号。只有 tools/call 保证有：Codex 的 tools/list、initialize 里取不到 */
export const SESSION_HEADER = 'x-agent-panel-session'
/** 这次调用在转接程序里已经等了多少毫秒（例如等面板重启），从总时间里扣 */
export const SPENT_HEADER = 'x-agent-panel-spent'

/** tools/list 结果的 _meta 里的键：认出来的项目根，没有项目为空串。转接程序按它决定存进哪份缓存 */
export const ROOT_META = 'agent-panel/root'

/** 凭据放在 authorization 里的写法（hello 不带） */
export const bearerOf = (k: { id: string; key: string }) => `Bearer ${k.id}.${k.key}`
/** 拆开凭据；写法不对返回 undefined */
export function parseBearer(header: string | undefined): { id: string; key: string } | undefined {
  const m = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(header ?? '')
  return m ? { id: m[1]!, key: m[2]! } : undefined
}

/**
 * 连上先问一次 hello，proof 对得上才发凭据：面板关了以后，entry.json 里的端口可能被别的程序占着。
 * id 是凭据文件里的 id，nonce 每次现生成；proof 是 HMAC-SHA256(key, nonce) 的 base64url，key 按字符串直接当密钥、不解码
 */
export interface HelloBody {
  id: string
  nonce: string
}
export interface HelloReply {
  proof: string
  version: string
}
