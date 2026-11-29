/**
 * 后台命令先在工具里等一会儿（ADR 0067 第 5 节「一分钟内能等到的在工具里等到再返回」）。
 * 增量 UE 编译常常十秒内就完：以前 request_build / run_background 交出去就返回，模型先写一段收尾总结结束这一轮，
 * 结果再推一封信把它叫醒——多一次几十万 token 的调用，界面上还留一条和实际相反的「还没编译通过」（2026-11-29 实跑分析 3.1）。
 * 现在等 INLINE_JOB_WAIT_MS：期间跑完的结果直接放进工具返回、不再推信；没跑完的照常转后台、跑完推回
 */
import { bgJobIds, bgResultHead } from '../panel-tools.ts'

/** 在工具里最多等多久（用户 2026-11-29 定 30 秒） */
export const INLINE_JOB_WAIT_MS = 30_000

/**
 * 交出去以后的工具返回：一条都没跑完时原样；跑完的接在后面（带结果段的开头，界面按它收掉那一行的转圈）。
 * 全部跑完时只留交出去的那一句（界面按它认编号）：「结果会推回给你、不要干等」、计划步骤挂上等待这些话都已经不对了
 */
export function inlineJobInfo(info: string, done: { id: string; text: string }[]) {
  if (!done.length) return info
  const ids = bgJobIds(info)
  const all = ids.length > 0 && ids.every((id) => done.some((d) => d.id === id))
  const results = done.map((d) => `${bgResultHead(d.id)}${d.text}`).join('\n\n')
  if (!all) return `${info}\n\n${results}`
  const first =
    /已申请编译（[^\n]*?），编号 [0-9a-f、]+。/.exec(info)?.[0] ??
    /已放到后台（编号 [0-9a-f]{8}）/.exec(info)?.[0]?.concat('。') ??
    info.split('\n')[0]
  return `${first}面板在工具里等到了结果：\n\n${results}`
}

/** 交出去的工具返回里要等的编号（常驻服务没有「已放到后台（编号…）」那句，自然不等） */
export const inlineWaitIds = (info: string) => bgJobIds(info)
