/**
 * 「小工具」页的接口契约（ADR 0062 的写法）。一个工具一组接口，路径都在 /tools/<工具 id> 下。
 */
import { z } from 'zod'
import { GhDownloadJob, GhDownloadOverview, GhDownloadStart } from '../tools/gh-download.ts'
import {
  AliyunApplyResult,
  AliyunServerList,
  FrpsAction,
  FrpsStatus,
  FrpConfigSave,
  FrpLoginResult,
  FrpOverview,
  FrpSshBody,
  FrpTestResult,
  FrpsDiff,
  RdpReport,
} from '../tools/frp/schema.ts'
import { endpoint } from './define.ts'

const Empty = z.object({})

export const toolsContract = {
  /** GitHub 加速下载：下载记录、默认目录、设置里的下载来源 */
  ghDownloads: endpoint({ method: 'GET', path: '/tools/gh-download', res: GhDownloadOverview }),
  ghDownloadStart: endpoint({ method: 'POST', path: '/tools/gh-download', body: GhDownloadStart, res: GhDownloadJob }),
  ghDownloadCancel: endpoint({
    method: 'POST',
    path: '/tools/gh-download/:id/cancel',
    body: z.object({}),
    res: GhDownloadJob,
  }),
  /** 在文件夹里显示下好的文件 */
  ghDownloadReveal: endpoint({
    method: 'POST',
    path: '/tools/gh-download/:id/reveal',
    body: z.object({}),
    res: z.object({ ok: z.boolean() }),
  }),
  /** 从记录里移掉（不删文件） */
  ghDownloadRemove: endpoint({
    method: 'DELETE',
    path: '/tools/gh-download/:id',
    res: z.object({ ok: z.boolean() }),
  }),
  /** 远程桌面（frp）：整份状态（配置、保密项设没设、程序包、frpc、作业） */
  frp: endpoint({ method: 'GET', path: '/tools/frp', res: FrpOverview }),
  frpSave: endpoint({ method: 'PUT', path: '/tools/frp/config', body: FrpConfigSave, res: FrpOverview }),
  /** 只看看服务器的情况、记下指纹，不改东西 */
  frpTestLogin: endpoint({ method: 'POST', path: '/tools/frp/test-login', body: FrpSshBody, res: FrpLoginResult }),
  /** 部署 / 同步：马上返回，进度经页面推送 */
  frpDeploy: endpoint({ method: 'POST', path: '/tools/frp/deploy', body: FrpSshBody, res: FrpOverview }),
  frpSyncPreview: endpoint({ method: 'POST', path: '/tools/frp/sync/preview', body: FrpSshBody, res: FrpsDiff }),
  frpSync: endpoint({ method: 'POST', path: '/tools/frp/sync', body: FrpSshBody, res: FrpOverview }),
  frpStart: endpoint({ method: 'POST', path: '/tools/frp/start', body: Empty, res: FrpOverview }),
  frpStop: endpoint({ method: 'POST', path: '/tools/frp/stop', body: Empty, res: FrpOverview }),
  frpConnTest: endpoint({ method: 'POST', path: '/tools/frp/conn-test', body: FrpSshBody, res: FrpTestResult }),
  frpRdpCheck: endpoint({ method: 'GET', path: '/tools/frp/rdp', res: RdpReport }),
  /** 换一个 frp 令牌：要再「同步参数」才生效 */
  frpRegenToken: endpoint({ method: 'POST', path: '/tools/frp/token', body: Empty, res: FrpOverview }),
  /** 服务器重装后指纹变了：用户确认后忘掉旧指纹 */
  frpForgetHostKey: endpoint({ method: 'POST', path: '/tools/frp/forget-host-key', body: Empty, res: FrpOverview }),
  /** 从服务器删掉面板密钥，以后改用密码 */
  frpRevokeKey: endpoint({ method: 'POST', path: '/tools/frp/revoke-key', body: FrpSshBody, res: FrpOverview }),
  frpAliyunApply: endpoint({ method: 'POST', path: '/tools/frp/aliyun', body: Empty, res: AliyunApplyResult }),
  /** 阿里云账号下的 ECS 和轻量服务器（公网 IP 下拉）：填了 AccessKey 用它，否则用「账号授权」里的阿里云 CLI */
  frpAliyunServers: endpoint({
    method: 'POST',
    path: '/tools/frp/aliyun/servers',
    body: z.object({ refresh: z.boolean().optional() }),
    res: AliyunServerList,
  }),
  /** 只下载本机要用的程序包（frpc，以及按服务器架构的 frps） */
  frpDownload: endpoint({ method: 'POST', path: '/tools/frp/download', body: Empty, res: FrpOverview }),
  /** 登录服务器查 frps 的情况（装没装、版本、运行、端口、日志） */
  frpsStatus: endpoint({ method: 'POST', path: '/tools/frp/frps/status', body: FrpSshBody, res: FrpsStatus }),
  /** 重启 / 停止 / 启动服务器上的 frps */
  frpsAction: endpoint({
    method: 'POST',
    path: '/tools/frp/frps/action',
    body: FrpSshBody.extend({ action: FrpsAction }),
    res: FrpsStatus,
  }),
  frpClearJob: endpoint({ method: 'POST', path: '/tools/frp/job/clear', body: Empty, res: FrpOverview }),
}
