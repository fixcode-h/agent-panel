/**
 * 没通过面板核对、照样交给用户看的一版（报告 B4，2026-12-23）：同样的问题连着退回到上限时，以前是让 Agent 停下，
 * 用户只看到一行警告和退回原文，报告本身看不到、也没有可点的地方。现在把最后一版原样记成一份报告，
 * 标「未通过核对」并列出没过的条目，用户照常能确认、退回、贴日志或取消。
 * 这一版不会被面板自动通过、不会按对话里的话记成确认，也不算自证闭环：要用户亲手点。
 * 只放纯函数；发给 Agent 的话不翻译
 */
import type { Diagnosis } from './diagnosis-schema.ts'
import { t } from '../i18n.ts'

export const isUnchecked = (d: Pick<Diagnosis, 'unchecked'>) => !!d.unchecked?.length

/** 决策卡上的胶囊：不是这种版本返回空数组 */
export const uncheckedTag = (d: Pick<Diagnosis, 'unchecked'>) =>
  isUnchecked(d) ? [{ text: t('未通过核对'), tone: 'danger' as const }] : []

/** 弹窗顶上那句说明：等用户决定时说能怎么做；处理过的底下已经没有按钮，只说有几处没过 */
export function uncheckedHint(d: Pick<Diagnosis, 'unchecked' | 'status'>): string {
  const n = d.unchecked?.length ?? 0
  return d.status === 'pending'
    ? t('退回了几次还是有 {n} 处没过，面板把最后一版原样给你看：下面这几处没有核实过，你可以照样确认，或者退回让它改', {
        n,
      })
    : t('这一版交给你看的时候还有 {n} 处没过面板的核对，下面这几处没有核实过', { n })
}

const list = (xs: string[]) => xs.map((x, i) => `${i + 1}. ${x}`).join('\n')

/** 交上来第 n 次还是没过、原样交给用户：给 Agent 的话。「报告 #n」要留着，对话里那一行按它认是哪一份 */
export const uncheckedInfo = (version: number, runs: number, problems: string[]) =>
  `这一段已经退回 ${runs} 次，面板不再退回：这一版原样交给用户看了（报告 #${version}），标着「未通过核对」和下面没过的条目，等用户决定。
${list(problems)}

现在结束这一轮回复：告诉用户卡在哪几条、你查到了什么。不要再交、不要改任何文件；用户的决定会作为新消息交给你。`

/** 用户对这一版做了决定：把没过的条目一起带回去，免得它以为都对了 */
export function uncheckedNote(d: Pick<Diagnosis, 'unchecked' | 'status'>): string {
  if (!d.unchecked?.length || d.status === 'cancelled') return ''
  return d.status === 'approved'
    ? `\n\n这一版有 ${d.unchecked.length} 处没通过面板核对，用户看过、照样确认了：\n${list(d.unchecked)}\n先用 update_bug_case 把能补的补上，下一版不要再带着；方案里没写 files 的，补上后再交一次 phase: plan，面板只放行方案里的文件。`
    : `\n\n这一版还有 ${d.unchecked.length} 处没通过面板核对，再交之前一起改好：\n${list(d.unchecked)}`
}
