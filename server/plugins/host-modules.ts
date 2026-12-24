// 生成物，不要手改：改 shared/plugins/host-modules.json 后跑 node scripts/gen-host-modules.mjs
import * as serverAsks from '../asks.ts'
import * as serverAttachments from '../attachments.ts'
import * as serverAuth from '../auth.ts'
import * as serverBridge from '../bridge.ts'
import * as serverCustomToolsHost from '../custom-tools/host.ts'
import * as serverDocsRootCache from '../docs/root-cache.ts'
import * as serverDownload from '../download.ts'
import * as serverExecFindCommand from '../exec/find-command.ts'
import * as serverExecGit from '../exec/git.ts'
import * as serverExecInvoke from '../exec/invoke.ts'
import * as serverExecProcess from '../exec/process.ts'
import * as serverExecRetryPolicy from '../exec/retry-policy.ts'
import * as serverExecTracked from '../exec/tracked.ts'
import * as serverExecVcsHistory from '../exec/vcs-history.ts'
import * as serverExecVcsRun from '../exec/vcs-run.ts'
import * as serverFileIndexIndexed from '../file-index/indexed.ts'
import * as serverFs from '../fs.ts'
import * as serverImage from '../image.ts'
import * as serverImageGenProviders from '../image-gen/providers.ts'
import * as serverJobsRegistry from '../jobs/registry.ts'
import * as serverLog from '../log.ts'
import * as serverMcpLibraryCliEntry from '../mcp-library/cli-entry.ts'
import * as serverMcpLibraryExternal from '../mcp-library/external.ts'
import * as serverMemoIndex from '../memo/index.ts'
import * as serverMergeBuild from '../merge-build.ts'
import * as serverNet from '../net.ts'
import * as serverOneshotIndex from '../oneshot/index.ts'
import * as serverOpen from '../open.ts'
import * as serverP4Split from '../p4-split.ts'
import * as serverPluginsMcp from './mcp.ts'
import * as serverPluginsMcpEndpointElicit from './mcp-endpoint/elicit.ts'
import * as serverPluginsMcpEndpointHttp from './mcp-endpoint/http.ts'
import * as serverPluginsMcpEndpointJobBox from './mcp-endpoint/job-box.ts'
import * as serverPluginsMcpEndpointRpc from './mcp-endpoint/rpc.ts'
import * as serverPluginsMcpEndpointStdio from './mcp-endpoint/stdio.ts'
import * as serverProjectDataIndex from '../project-data/index.ts'
import * as serverProjectsAnalyze from '../projects-analyze.ts'
import * as serverSettings from '../settings.ts'
import * as serverShells from '../shells.ts'
import * as serverSkillsCliInstall from '../skills/cli-install.ts'
import * as serverSlash from '../slash.ts'
import * as serverStore from '../store.ts'
import * as serverStyles from '../styles.ts'
import * as serverTaskFiles from '../task-files.ts'
import * as serverUploads from '../uploads.ts'
import * as serverVcsDetect from '../vcs/detect.ts'
import * as serverVcsP4Path from '../vcs/p4-path.ts'
import * as serverVcsP4Plan from '../vcs/p4-plan.ts'
import * as serverVcsPending from '../vcs/pending.ts'
import * as serverVcsRun from '../vcs/run.ts'
import * as serverVcsTrackedFiles from '../vcs/tracked-files.ts'
import * as serverWatchDir from '../watch/dir.ts'
import * as serverWatchFiles from '../watch/files.ts'
import * as serverWatchTree from '../watch/tree.ts'
import * as serverXlsx from '../xlsx.ts'
import * as serverZip from '../zip.ts'
import * as sharedAssist from '../../shared/assist.ts'
import * as sharedBrowserExt from '../../shared/browser-ext.ts'
import * as sharedCliSpec from '../../shared/cli-spec.ts'
import * as sharedClis from '../../shared/clis.ts'
import * as sharedComposer from '../../shared/composer.ts'
import * as sharedCsv from '../../shared/csv.ts'
import * as sharedDuration from '../../shared/duration.ts'
import * as sharedFiles from '../../shared/files.ts'
import * as sharedFix from '../../shared/fix.ts'
import * as sharedI18n from '../../shared/i18n.ts'
import * as sharedMcpCatalogDescribe from '../../shared/mcp-catalog/describe.ts'
import * as sharedMcpLibraryPluginEntry from '../../shared/mcp-library/plugin-entry.ts'
import * as sharedMirrorsRegistry from '../../shared/mirrors/registry.ts'
import * as sharedPinyin from '../../shared/pinyin.ts'
import * as sharedPromptLang from '../../shared/prompt-lang.ts'
import * as sharedRaster from '../../shared/raster.ts'
import * as sharedReviewSemantic from '../../shared/review/semantic.ts'
import * as sharedSchema from '../../shared/schema.ts'
import * as sharedSettings from '../../shared/settings.ts'
import * as sharedSheetDiff from '../../shared/sheet-diff.ts'
import * as sharedSheetHeader from '../../shared/sheet-header.ts'
import * as sharedStyleTypes from '../../shared/style-types.ts'
import * as sharedStyles from '../../shared/styles.ts'
import * as sharedTask from '../../shared/task.ts'
import * as sharedText from '../../shared/text.ts'
import * as sharedTextMatchIndex from '../../shared/text-match/index.ts'
import * as zod from 'zod'

/**
 * 插件服务端能直接 import 的面板模块（插件接口 4，ADR 0059）。键是面板源码里的路径（不带扩展名），
 * 清单在 shared/plugins/host-modules.json（插件仓库 sdk/ 里有副本，插件构建时按它把这些 import 接到
 * globalThis.__agentPanelServer.modules）。插件拿到的是面板进程里正在用的同一份：跑 CLI、提问、设置、出图的状态都和面板一致。
 * 整块搬出去的功能（UI 设计）靠它用面板跑 CLI、出图和提问的能力，不用另起一套。
 */
export const SERVER_HOST_MODULES: Record<string, object> = {
  'server/asks': serverAsks,
  'server/attachments': serverAttachments,
  'server/auth': serverAuth,
  'server/bridge': serverBridge,
  'server/custom-tools/host': serverCustomToolsHost,
  'server/docs/root-cache': serverDocsRootCache,
  'server/download': serverDownload,
  'server/exec/find-command': serverExecFindCommand,
  'server/exec/git': serverExecGit,
  'server/exec/invoke': serverExecInvoke,
  'server/exec/process': serverExecProcess,
  'server/exec/retry-policy': serverExecRetryPolicy,
  'server/exec/tracked': serverExecTracked,
  'server/exec/vcs-history': serverExecVcsHistory,
  'server/exec/vcs-run': serverExecVcsRun,
  'server/file-index/indexed': serverFileIndexIndexed,
  'server/fs': serverFs,
  'server/image': serverImage,
  'server/image-gen/providers': serverImageGenProviders,
  'server/jobs/registry': serverJobsRegistry,
  'server/log': serverLog,
  'server/mcp-library/cli-entry': serverMcpLibraryCliEntry,
  'server/mcp-library/external': serverMcpLibraryExternal,
  'server/memo/index': serverMemoIndex,
  'server/merge-build': serverMergeBuild,
  'server/net': serverNet,
  'server/oneshot/index': serverOneshotIndex,
  'server/open': serverOpen,
  'server/p4-split': serverP4Split,
  'server/plugins/mcp': serverPluginsMcp,
  'server/plugins/mcp-endpoint/elicit': serverPluginsMcpEndpointElicit,
  'server/plugins/mcp-endpoint/http': serverPluginsMcpEndpointHttp,
  'server/plugins/mcp-endpoint/job-box': serverPluginsMcpEndpointJobBox,
  'server/plugins/mcp-endpoint/rpc': serverPluginsMcpEndpointRpc,
  'server/plugins/mcp-endpoint/stdio': serverPluginsMcpEndpointStdio,
  'server/project-data/index': serverProjectDataIndex,
  'server/projects-analyze': serverProjectsAnalyze,
  'server/settings': serverSettings,
  'server/shells': serverShells,
  'server/skills/cli-install': serverSkillsCliInstall,
  'server/slash': serverSlash,
  'server/store': serverStore,
  'server/styles': serverStyles,
  'server/task-files': serverTaskFiles,
  'server/uploads': serverUploads,
  'server/vcs/detect': serverVcsDetect,
  'server/vcs/p4-path': serverVcsP4Path,
  'server/vcs/p4-plan': serverVcsP4Plan,
  'server/vcs/pending': serverVcsPending,
  'server/vcs/run': serverVcsRun,
  'server/vcs/tracked-files': serverVcsTrackedFiles,
  'server/watch/dir': serverWatchDir,
  'server/watch/files': serverWatchFiles,
  'server/watch/tree': serverWatchTree,
  'server/xlsx': serverXlsx,
  'server/zip': serverZip,
  'shared/assist': sharedAssist,
  'shared/browser-ext': sharedBrowserExt,
  'shared/cli-spec': sharedCliSpec,
  'shared/clis': sharedClis,
  'shared/composer': sharedComposer,
  'shared/csv': sharedCsv,
  'shared/duration': sharedDuration,
  'shared/files': sharedFiles,
  'shared/fix': sharedFix,
  'shared/i18n': sharedI18n,
  'shared/mcp-catalog/describe': sharedMcpCatalogDescribe,
  'shared/mcp-library/plugin-entry': sharedMcpLibraryPluginEntry,
  'shared/mirrors/registry': sharedMirrorsRegistry,
  'shared/pinyin': sharedPinyin,
  'shared/prompt-lang': sharedPromptLang,
  'shared/raster': sharedRaster,
  'shared/review/semantic': sharedReviewSemantic,
  'shared/schema': sharedSchema,
  'shared/settings': sharedSettings,
  'shared/sheet-diff': sharedSheetDiff,
  'shared/sheet-header': sharedSheetHeader,
  'shared/style-types': sharedStyleTypes,
  'shared/styles': sharedStyles,
  'shared/task': sharedTask,
  'shared/text': sharedText,
  'shared/text-match/index': sharedTextMatchIndex,
  zod,
}

/** 插件的服务端入口 import 之前调：把开放的模块挂到全局 */
export function exposeHostModules() {
  ;(globalThis as { __agentPanelServer?: unknown }).__agentPanelServer ??= { modules: SERVER_HOST_MODULES }
}
