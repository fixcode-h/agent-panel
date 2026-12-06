/**
 * 插件写进 CLI 全局配置、给面板外的 Agent 用的 MCP 条目（ADR 0098），在 env 里带这个标记（值是插件 id）：
 * - 面板代理外部服务（ADR 0085）时认出它，不再代理——面板对话已经由面板直接挂着这个插件的工具；
 * - 面板起的 CLI 环境里带 PANEL_RUN_ENV：CLI 自己读全局配置起了这个条目时，条目的程序据此知道是在面板里，不再给工具，免得同一套工具出现两份。
 */
export const PLUGIN_ENTRY_ENV = 'AGENT_PANEL_PLUGIN_ENTRY'

/** 面板起的每个 CLI 进程都带：值是 1 */
export const PANEL_RUN_ENV = 'AGENT_PANEL_RUN'

export const isPluginEntry = (sv: { env?: Record<string, string> }) => !!sv.env?.[PLUGIN_ENTRY_ENV]
