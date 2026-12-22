/**
 * 「小工具」页的接口契约（ADR 0062 的写法）。一个工具一组接口，路径都在 /tools/<工具 id> 下。
 */
import { z } from 'zod'
import { GhDownloadJob, GhDownloadOverview, GhDownloadStart } from '../tools/gh-download.ts'
import {
  AliyunApplyResult,
  AliyunServerList,
  FrpcState,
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
import { PanList, PanOverview, PanSettings, PanShareQuery, PanStart } from '../tools/baidu-pan/schema.ts'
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
  /** 只要本机 frpc 的状态：小工具列表用，不查阿里云登录（那要起进程），之后跟着 frp 推送走 */
  frpcState: endpoint({ method: 'GET', path: '/tools/frp/state', res: z.object({ state: FrpcState }) }),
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
  /** 本机令牌改用服务器上 frps.toml 里的（换过数据目录、点过「换一个」没同步时，不用改服务器） */
  frpsAdoptToken: endpoint({ method: 'POST', path: '/tools/frp/frps/adopt-token', body: FrpSshBody, res: FrpsStatus }),
  frpClearJob: endpoint({ method: 'POST', path: '/tools/frp/job/clear', body: Empty, res: FrpOverview }),
  /** 百度网盘下载：整份状态（命令行、账号、任务、设置），变化经页面推送 */
  pan: endpoint({ method: 'GET', path: '/tools/baidu-pan', res: PanOverview }),
  /** 下载并运行百度官方命令行的安装器：马上返回，进度经推送 */
  panInstall: endpoint({ method: 'POST', path: '/tools/baidu-pan/install', body: Empty, res: PanOverview }),
  /** 授权：第一次拿到网页地址，用户在网页里同意后再调一次领凭据；confirmed 表示看过安全须知点了按钮 */
  panLogin: endpoint({
    method: 'POST',
    path: '/tools/baidu-pan/login',
    body: z.object({ confirmed: z.literal(true) }),
    res: PanOverview,
  }),
  panLogout: endpoint({ method: 'POST', path: '/tools/baidu-pan/logout', body: Empty, res: PanOverview }),
  panRefresh: endpoint({ method: 'POST', path: '/tools/baidu-pan/refresh', body: Empty, res: PanOverview }),
  panSettings: endpoint({ method: 'PUT', path: '/tools/baidu-pan/settings', body: PanSettings, res: PanOverview }),
  /** 分享链接里有什么（只看，不转存），一页 100 项 */
  panShare: endpoint({ method: 'POST', path: '/tools/baidu-pan/share', body: PanShareQuery, res: PanList }),
  /** 自己网盘「我的应用数据/bdpan」里的文件：百度只开放这个目录 */
  panDrive: endpoint({
    method: 'POST',
    path: '/tools/baidu-pan/drive',
    body: z.object({ dir: z.string().optional() }),
    res: PanList,
  }),
  panStart: endpoint({ method: 'POST', path: '/tools/baidu-pan/jobs', body: PanStart, res: PanOverview }),
  panCancel: endpoint({ method: 'POST', path: '/tools/baidu-pan/jobs/:id/cancel', body: Empty, res: PanOverview }),
  panRetry: endpoint({ method: 'POST', path: '/tools/baidu-pan/jobs/:id/retry', body: Empty, res: PanOverview }),
  /** 不等夜里，现在就下 */
  panNow: endpoint({ method: 'POST', path: '/tools/baidu-pan/jobs/:id/now', body: Empty, res: PanOverview }),
  panReveal: endpoint({ method: 'POST', path: '/tools/baidu-pan/jobs/:id/reveal', body: Empty, res: PanOverview }),
  panRemove: endpoint({ method: 'DELETE', path: '/tools/baidu-pan/jobs/:id', res: PanOverview }),
  /** 清空结束了的记录，不删文件，在下的、排队的不动 */
  panClear: endpoint({ method: 'POST', path: '/tools/baidu-pan/clear', body: Empty, res: PanOverview }),
}
