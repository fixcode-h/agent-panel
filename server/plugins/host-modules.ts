import * as serverAsks from '../asks.ts'
import * as serverAttachments from '../attachments.ts'
import * as serverAuth from '../auth.ts'
import * as serverBridge from '../bridge.ts'
import * as serverImageGenProviders from '../image-gen/providers.ts'
import * as serverSkillsCliInstall from '../skills/cli-install.ts'
import * as serverComfy from '../comfy.ts'
import * as serverCustomToolsHost from '../custom-tools/host.ts'
import * as serverDocsRootCache from '../docs/root-cache.ts'
import * as serverDownload from '../download.ts'
import * as serverProjectData from '../project-data/index.ts'
import * as serverExecFindCommand from '../exec/find-command.ts'
import * as serverExecGit from '../exec/git.ts'
import * as serverExecInvoke from '../exec/invoke.ts'
import * as serverExecProcess from '../exec/process.ts'
import * as serverExecTracked from '../exec/tracked.ts'
import * as serverExecRetryPolicy from '../exec/retry-policy.ts'
import * as serverExecVcsHistory from '../exec/vcs-history.ts'
import * as serverExecVcsRun from '../exec/vcs-run.ts'
import * as serverFileIndexIndexed from '../file-index/indexed.ts'
import * as serverFs from '../fs.ts'
import * as serverJobsRegistry from '../jobs/registry.ts'
import * as serverImage from '../image.ts'
import * as serverLog from '../log.ts'
import * as serverMergeBuild from '../merge-build.ts'
import * as serverNet from '../net.ts'
import * as serverOpen from '../open.ts'
import * as serverP4Split from '../p4-split.ts'
import * as serverPluginsMcp from './mcp.ts'
import * as serverPluginsMcpRpc from './mcp-endpoint/rpc.ts'
import * as serverPluginsMcpHttp from './mcp-endpoint/http.ts'
import * as serverMcpCliEntry from '../mcp-library/cli-entry.ts'
import * as serverMcpExternal from '../mcp-library/external.ts'
import * as sharedMcpPluginEntry from '../../shared/mcp-library/plugin-entry.ts'
import * as serverProjectsAnalyze from '../projects-analyze.ts'
import * as serverSettings from '../settings.ts'
import * as serverShells from '../shells.ts'
import * as serverSlash from '../slash.ts'
import * as serverStore from '../store.ts'
import * as serverStyles from '../styles.ts'
import * as serverTaskFiles from '../task-files.ts'
import * as serverUploads from '../uploads.ts'
import * as serverVcsDetect from '../vcs/detect.ts'
import * as serverVcsP4Plan from '../vcs/p4-plan.ts'
import * as serverVcsPending from '../vcs/pending.ts'
import * as serverVcsRun from '../vcs/run.ts'
import * as serverMemo from '../memo/index.ts'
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
import * as sharedLocalImage from '../../shared/local-image.ts'
import * as sharedLocalPrompts from '../../shared/local-prompts.ts'
import * as sharedMirrors from '../../shared/mirrors/registry.ts'
import * as sharedMcpDescribe from '../../shared/mcp-catalog/describe.ts'
import * as sharedMoss from '../../shared/moss.ts'
import * as sharedPinyin from '../../shared/pinyin.ts'
import * as sharedTextMatch from '../../shared/text-match/index.ts'
import * as sharedPromptLang from '../../shared/prompt-lang.ts'
import * as sharedRaster from '../../shared/raster.ts'
import * as sharedRestoreThresholds from '../../shared/restore/thresholds.ts'
import * as sharedReviewSemantic from '../../shared/review/semantic.ts'
import * as sharedSchema from '../../shared/schema.ts'
import * as sharedSettings from '../../shared/settings.ts'
import * as sharedSheetDiff from '../../shared/sheet-diff.ts'
import * as sharedSheetHeader from '../../shared/sheet-header.ts'
import * as sharedStyleTypes from '../../shared/style-types.ts'
import * as sharedStyles from '../../shared/styles.ts'
import * as sharedStyleRulesText from '../../shared/style/rules-text.ts'
import * as sharedTask from '../../shared/task.ts'
import * as sharedText from '../../shared/text.ts'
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
  'server/comfy': serverComfy,
  'server/custom-tools/host': serverCustomToolsHost,
  'server/docs/root-cache': serverDocsRootCache,
  'server/download': serverDownload,
  'server/exec/find-command': serverExecFindCommand,
  'server/exec/git': serverExecGit,
  'server/exec/invoke': serverExecInvoke,
  'server/exec/process': serverExecProcess,
  'server/exec/tracked': serverExecTracked,
  'server/exec/retry-policy': serverExecRetryPolicy,
  'server/exec/vcs-history': serverExecVcsHistory,
  'server/exec/vcs-run': serverExecVcsRun,
  'server/file-index/indexed': serverFileIndexIndexed,
  'server/image-gen/providers': serverImageGenProviders,
  'server/fs': serverFs,
  'server/jobs/registry': serverJobsRegistry,
  'server/image': serverImage,
  'server/log': serverLog,
  'server/merge-build': serverMergeBuild,
  'server/net': serverNet,
  'server/open': serverOpen,
  'server/p4-split': serverP4Split,
  'server/plugins/mcp': serverPluginsMcp,
  'server/plugins/mcp-endpoint/rpc': serverPluginsMcpRpc,
  'server/plugins/mcp-endpoint/http': serverPluginsMcpHttp,
  'server/mcp-library/cli-entry': serverMcpCliEntry,
  'server/mcp-library/external': serverMcpExternal,
  'server/project-data/index': serverProjectData,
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
  'server/vcs/p4-plan': serverVcsP4Plan,
  'server/vcs/pending': serverVcsPending,
  'server/vcs/run': serverVcsRun,
  'server/memo/index': serverMemo,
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
  'shared/local-image': sharedLocalImage,
  'shared/local-prompts': sharedLocalPrompts,
  'shared/mirrors/registry': sharedMirrors,
  'shared/mcp-catalog/describe': sharedMcpDescribe,
  'shared/mcp-library/plugin-entry': sharedMcpPluginEntry,
  'shared/moss': sharedMoss,
  'shared/pinyin': sharedPinyin,
  'shared/text-match/index': sharedTextMatch,
  'shared/prompt-lang': sharedPromptLang,
  'shared/raster': sharedRaster,
  'shared/restore/thresholds': sharedRestoreThresholds,
  'shared/review/semantic': sharedReviewSemantic,
  'shared/schema': sharedSchema,
  'shared/settings': sharedSettings,
  'shared/sheet-diff': sharedSheetDiff,
  'shared/sheet-header': sharedSheetHeader,
  'shared/style-types': sharedStyleTypes,
  'shared/style/rules-text': sharedStyleRulesText,
  'shared/styles': sharedStyles,
  'shared/task': sharedTask,
  'shared/text': sharedText,
  zod,
}

/** 插件的服务端入口 import 之前调：把开放的模块挂到全局 */
export function exposeHostModules() {
  ;(globalThis as { __agentPanelServer?: unknown }).__agentPanelServer ??= { modules: SERVER_HOST_MODULES }
}
