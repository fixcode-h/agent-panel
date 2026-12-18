/**
 * 外部 CLI 授权（GitHub CLI 这类，shared/integrations.ts）的接口契约（写法见 ./define.ts；
 * 服务端 server/integrations 的 /integrations/*）：检测、浏览器授权、token 授权、一键安装、退出。
 * 备用登录信息在 ./integration-credentials.ts
 */
import { z } from 'zod'
import type { IntegrationInstallJob, IntegrationLoginJob, IntegrationView } from '../integrations.ts'
import { endpoint, shaped } from './define.ts'

const ViewShape = z.looseObject({ id: z.string(), name: z.string(), installed: z.boolean(), authed: z.boolean() })
const View = shaped<IntegrationView>(ViewShape)
const Status = z.enum(['running', 'done', 'failed'])
const LoginShape = z.looseObject({ id: z.string(), integration: z.string(), status: Status })
const InstallShape = z.looseObject({ integration: z.string(), status: Status, method: z.string() })

export const integrationsContract = {
  /** 查询参数 refresh=1：重新检测，不用上次的结果 */
  list: endpoint({ method: 'GET', path: '/integrations', res: shaped<IntegrationView[]>(z.array(ViewShape)) }),
  login: endpoint({
    method: 'POST',
    path: '/integrations/:id/login',
    body: z.object({}),
    res: shaped<IntegrationLoginJob>(LoginShape),
  }),
  /** 正在进行的授权；没有时是 null（探查那边读成 undefined，两种都认） */
  loginStatus: endpoint({
    method: 'GET',
    path: '/integrations/:id/login',
    res: shaped<IntegrationLoginJob | null>(LoginShape.nullish()),
  }),
  token: endpoint({
    method: 'POST',
    path: '/integrations/:id/login/token',
    body: z.object({ token: z.string() }),
    res: View,
  }),
  cancelLogin: endpoint({ method: 'DELETE', path: '/integrations/:id/login', res: z.object({ ok: z.literal(true) }) }),
  install: endpoint({
    method: 'POST',
    path: '/integrations/:id/install',
    body: z.object({}),
    res: shaped<IntegrationInstallJob>(InstallShape),
  }),
  /** 正在进行的安装；没有时是 null */
  installStatus: endpoint({
    method: 'GET',
    path: '/integrations/:id/install',
    res: shaped<IntegrationInstallJob | null>(InstallShape.nullish()),
  }),
  logout: endpoint({ method: 'POST', path: '/integrations/:id/logout', body: z.object({}), res: View }),
}
