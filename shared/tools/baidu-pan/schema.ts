/** 小工具「百度网盘下载」的数据结构：命令行和账号的状态、文件、下载任务、设置，接口和推送共用 */
import { z } from 'zod'

/** 网盘或分享里的一项。fsid 一直按字符串存：超过 2^53 的数字转来转去会变 */
export const PanFile = z.object({
  fsid: z.string(),
  name: z.string(),
  /** 分享里的路径，或网盘里的 /apps/bdpan/… */
  path: z.string(),
  size: z.number(),
  isDir: z.boolean(),
  /** 修改时间（毫秒）；分享列表里百度不一定给 */
  mtime: z.number().optional(),
})
export type PanFile = z.infer<typeof PanFile>

export const PanCli = z.object({
  installed: z.boolean(),
  version: z.string(),
  /** 装了但版本太低，要重新装一次 */
  tooOld: z.boolean(),
  path: z.string(),
  /** 百度出了这个系统的安装器没有 */
  supported: z.boolean(),
  /** 正在安装：percent -1 表示不知道总大小或正在运行安装器 */
  installing: z.object({ step: z.string(), percent: z.number() }).nullable(),
  error: z.string(),
})
export type PanCli = z.infer<typeof PanCli>

export const PanVip = z.enum(['normal', 'vip', 'svip', 'unknown'])
export type PanVip = z.infer<typeof PanVip>

export const PanAccount = z.object({
  /** checking 还没查过；out 没登录；pending 等用户在网页里点同意；in 登录了；error 查不到（网络等） */
  state: z.enum(['checking', 'out', 'pending', 'in', 'error']),
  /** 授权网页的地址，pending 时有 */
  authUrl: z.string(),
  name: z.string(),
  vip: PanVip,
  quota: z.object({ total: z.number(), used: z.number() }).nullable(),
  /** 百度返回的说明或查询失败的原因 */
  message: z.string(),
})
export type PanAccount = z.infer<typeof PanAccount>

/** panel 面板下到本机；client 只转存到网盘，再交给百度客户端下 */
export const PanVia = z.enum(['panel', 'client'])
export type PanVia = z.infer<typeof PanVia>
export const PanWhen = z.enum(['now', 'night'])
export type PanWhen = z.infer<typeof PanWhen>

export const PanJobStatus = z.enum(['waiting', 'saving', 'downloading', 'done', 'failed', 'cancelled'])
export type PanJobStatus = z.infer<typeof PanJobStatus>

export const PanJob = z.object({
  id: z.string(),
  title: z.string(),
  /** 来自分享链接时有；从自己网盘里下的没有 */
  share: z.object({ url: z.string(), pwd: z.string(), all: z.boolean() }).optional(),
  files: z.array(PanFile),
  via: PanVia,
  when: PanWhen,
  /** 存到本机哪个目录 */
  dir: z.string(),
  status: PanJobStatus,
  received: z.number(),
  total: z.number().optional(),
  /** 命令行先占好了整个文件的大小，看不出下了多少：界面画不定进度 */
  blind: z.boolean().optional(),
  /** 转存到网盘的哪个目录（相对 /apps/bdpan） */
  remoteDir: z.string().optional(),
  /** 转存请求已经交给百度：重试时先看东西到没到，不重复提交 */
  submitted: z.boolean().optional(),
  /** 已经下好、移到目标目录的（按 files 的 fsid 或名字），重试时跳过 */
  finished: z.array(z.string()).default([]),
  /** 下好的文件在本机的位置 */
  outputs: z.array(z.string()).default([]),
  /** 在百度网盘里打开它的地址（命令行给的，pan.baidu.com） */
  openUrl: z.string().optional(),
  error: z.string().optional(),
  /** 百度让等一会儿再来（还有别的转存在跑）：这个时间之前不排它，原因写在 error 里 */
  notBefore: z.number().optional(),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
})
export type PanJob = z.infer<typeof PanJob>

const HM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export const PanSettings = z.object({
  /** 上次用的保存目录；空 = 本机「下载」文件夹 */
  dir: z.string().default(''),
  night: z.object({ from: HM, to: HM }).default({ from: '00:00', to: '08:00' }),
})
export type PanSettings = z.infer<typeof PanSettings>

export const PanOverview = z.object({
  cli: PanCli,
  account: PanAccount,
  jobs: z.array(PanJob),
  settings: PanSettings,
  /** 存任务和设置的文件坏了、已经挪去备份：给用户看的一句话；没坏是空串 */
  configNotice: z.string(),
  defaultDir: z.string(),
  /** 现在在不在「夜里下」的时段里 */
  nightNow: z.boolean(),
})
export type PanOverview = z.infer<typeof PanOverview>

export const PanShareQuery = z.object({
  link: z.string().min(1),
  pwd: z.string().optional(),
  /** 分享里的子目录；空 = 第一层 */
  dir: z.string().optional(),
  page: z.number().int().min(1).optional(),
})
export type PanShareQuery = z.infer<typeof PanShareQuery>

export const PanList = z.object({ items: z.array(PanFile), hasMore: z.boolean() })
export type PanList = z.infer<typeof PanList>

export const PanStart = z.object({
  /** 分享链接；从自己网盘里下时不给 */
  link: z.string().optional(),
  pwd: z.string().optional(),
  /** 选的就是分享第一层的全部 */
  all: z.boolean().optional(),
  files: z.array(PanFile).min(1).max(500),
  via: PanVia.default('panel'),
  when: PanWhen.default('now'),
  dir: z.string().optional(),
})
export type PanStart = z.infer<typeof PanStart>
