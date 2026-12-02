/**
 * 到达判断（插件接口 22，ADR 0093）：等用户把环境准备好（进到玩法点）时，按 until.by 找能判断的插件开始盯。
 * 只问在这个项目里打开了的插件；找不到或插件出错时返回给人看的原因，卡片照实写，用户仍可以手动点「完成了」
 */
import { t } from '../../shared/i18n.ts'
import { log } from '../log.ts'
import { pluginGate } from './project-gate.ts'
import { runningPlugins } from './runtime.ts'
import type { ArrivalRequest, ArrivalState, ArrivalWatcher } from './sdk.ts'

export type ArrivalHandle = Awaited<ReturnType<ArrivalWatcher['watch']>>

export async function watchArrival(
  req: ArrivalRequest,
  emit: (s: ArrivalState) => void,
): Promise<ArrivalHandle | string> {
  const by = String(req.until.by ?? '')
  for (const { id, plugin } of runningPlugins()) {
    if (plugin.arrival?.by !== by) continue
    const gate = await pluginGate(id, req.project.id)
    if (!gate.on) return gate.reason ?? t('这个项目没有打开能判断条件的插件')
    try {
      return await plugin.arrival.watch(req, emit)
    } catch (e) {
      log.warn('plugin', `插件 ${id} 开始判断到达条件出错`, e)
      return t('插件判断条件出错：{error}', { error: (e as Error).message })
    }
  }
  return t('没有能判断「{by}」条件的插件在运行', { by })
}
