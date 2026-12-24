/**
 * 设置「账号」和「API」的接口契约（写法见 ./define.ts；服务端 server/accounts.ts）。
 * 返回的结构是 shared/schema.ts、shared/accounts.ts 里的类型，这里只查界面必读的那几项
 */
import { z } from 'zod'
import { ApiConfig, type DetectedApi } from '../accounts.ts'
import type { ApiBalance } from '../cli/api-balance.ts'
import type { SpeedRow } from '../cli/api-speed.ts'
import type { CliAccounts, LoginJob, ProviderAuthCheck } from '../schema.ts'
import { endpoint, shaped } from './define.ts'

const Accounts = shaped<CliAccounts>(
  z.looseObject({
    cli: z.string(),
    canLogin: z.boolean(),
    canApi: z.boolean(),
    live: z.looseObject({ loggedIn: z.boolean(), email: z.string(), label: z.string() }),
    unsaved: z.boolean(),
    accounts: z.array(z.looseObject({ id: z.string(), name: z.string(), active: z.boolean() })),
  }),
)
const Login = z.looseObject({
  id: z.string(),
  cli: z.string(),
  status: z.enum(['running', 'done', 'failed']),
  url: z.string(),
  output: z.string(),
  startedAt: z.number(),
})
const Ok = z.object({ ok: z.literal(true) })
/** 页面手上的密钥只有末四位（shared/setting-fields/secrets.ts），服务端按 id 换成存着的那把 */
const ApiId = { id: z.string().optional() }
/** 读模型列表、测试连接要的那几项：地址、密钥、协议和认证头（名字只用在报错里） */
const ApiTarget = ApiConfig.pick({
  name: true,
  protocol: true,
  baseUrl: true,
  apiKey: true,
  authHeader: true,
}).extend(ApiId)
const Name = z.object({ name: z.string().default('') })

export const accountsContract = {
  list: endpoint({ method: 'GET', path: '/accounts', res: z.array(Accounts) }),
  /** 各个 CLI 自己配置里识别到的 API，页面确认后才存进全局 API 列表 */
  detectedApis: endpoint({
    method: 'GET',
    path: '/accounts/detected-apis',
    res: shaped<DetectedApi[]>(z.array(z.looseObject({ cli: z.string(), source: z.string(), api: z.looseObject({}) }))),
  }),
  /** 密钥解不开、要重新填的供应商（apis 的 id）：存密钥的文件丢了、坏了、换了一台机器 */
  lostKeys: endpoint({ method: 'GET', path: '/accounts/lost-keys', res: z.array(z.string()) }),
  loginStart: endpoint({
    method: 'POST',
    path: '/accounts/:cli/login',
    body: z.object({}),
    res: shaped<LoginJob>(Login),
  }),
  /** 没在登录时是 null（契约探查那边的调用把 null 读成 undefined，所以两种都认） */
  loginStatus: endpoint({
    method: 'GET',
    path: '/accounts/:cli/login',
    res: shaped<LoginJob | null>(Login.nullish()),
  }),
  loginInput: endpoint({
    method: 'POST',
    path: '/accounts/:cli/login/input',
    body: z.object({ text: z.string().default('') }),
    res: Ok,
  }),
  loginCancel: endpoint({ method: 'DELETE', path: '/accounts/:cli/login', res: Ok }),
  checkProviders: endpoint({
    method: 'GET',
    path: '/accounts/:cli/check',
    res: shaped<ProviderAuthCheck[]>(
      z.array(z.looseObject({ provider: z.string(), ready: z.boolean(), status: z.string() })),
    ),
  }),
  save: endpoint({ method: 'POST', path: '/accounts/:cli/save', body: Name, res: Accounts }),
  switch: endpoint({
    method: 'POST',
    path: '/accounts/:cli/switch',
    body: z.object({ id: z.string().default('') }),
    res: Accounts,
  }),
  logout: endpoint({ method: 'POST', path: '/accounts/:cli/logout', body: z.object({}), res: Accounts }),
  rename: endpoint({ method: 'PATCH', path: '/accounts/:cli/accounts/:id', body: Name, res: Accounts }),
  remove: endpoint({ method: 'DELETE', path: '/accounts/:cli/accounts/:id', res: Accounts }),
  apiModels: endpoint({
    method: 'POST',
    path: '/accounts/api-models',
    body: ApiTarget,
    res: z.object({ models: z.array(z.string()) }),
  }),
  /** 用一个模型真的发一次最小请求，确认这个模型是通的 */
  apiProbe: endpoint({
    method: 'POST',
    path: '/accounts/api-probe',
    body: ApiTarget.extend({ model: z.string().trim().min(1) }),
    res: z.looseObject({ model: z.string() }),
  }),
  /** 测速：各协议一小一大两个流式请求的首包和总耗时 */
  apiSpeed: endpoint({
    method: 'POST',
    path: '/accounts/api-speed',
    body: z.object({ api: ApiConfig, model: z.string() }),
    res: z.object({
      rows: shaped<SpeedRow[]>(z.array(z.looseObject({ protocol: z.string(), size: z.enum(['small', 'large']) }))),
    }),
  }),
  apiBalance: endpoint({
    method: 'POST',
    path: '/accounts/api-balance',
    body: ApiConfig.pick({ name: true, apiKey: true }).extend(ApiId),
    res: shaped<ApiBalance>(z.looseObject({ available: z.boolean(), rows: z.array(z.looseObject({})) })),
  }),
  /** 把某个 API 当前的设置写进正在用它的 CLI 配置文件，返回写了哪几个 */
  applyApi: endpoint({
    method: 'POST',
    path: '/accounts/apis/:id/apply',
    body: z.object({}),
    res: z.object({ clis: z.array(z.string()) }),
  }),
  /** apiId / apiProtocol 是页面上看到的，和已保存的对不上时服务端拒绝 */
  applyCliApi: endpoint({
    method: 'POST',
    path: '/accounts/clis/:cli/apply-api',
    body: z.object({ apiId: z.string().default(''), apiProtocol: z.string().default('') }),
    res: Ok,
  }),
}
