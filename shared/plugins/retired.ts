import { t } from '../i18n.ts'

/**
 * 已下线的插件：面板把它们依赖的能力删了，旧包装不上、也加载不了。
 * 不写这张表时只会报「要用的模块这个版本的面板没有开放，请先升级面板」，用户会以为是面板太旧（2026-12-10 删 ComfyUI 时加）
 */
const RETIRED: Record<string, () => string> = {
  comfy: () => t('「ComfyUI 工作流」插件已下线：面板不再支持本机 ComfyUI，生图改用 GPT 生图插件。请在插件页卸载它'),
}

/** 这个插件下线了吗：下线了返回给用户看的说明，没下线返回空串 */
export const retiredPluginNote = (id: string) => RETIRED[id]?.() ?? ''
