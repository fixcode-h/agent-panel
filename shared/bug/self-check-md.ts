/**
 * 报告上的「Agent 亲手验证」「还没验到」两节（ADR 0092，效果图 1、1b、3）：Markdown，和报告其他小节一样由 diagnosis-md 拼进去
 */
import type { BugSelfCheck, Diagnosis } from './diagnosis-schema.ts'
import { alert, table } from './md.ts'
import { hasGaps, selfGaps } from './self-check.ts'
import { t } from '../i18n.ts'

const ENV = (): Record<NonNullable<BugSelfCheck['env']>['kind'], string> => ({
  editor: t('编辑器世界'),
  pie: 'PIE',
  game: t('独立游戏'),
  server: t('服务端'),
  device: t('真机日志'),
  unit: t('单测'),
  other: '',
})

const METHOD = (): Record<BugSelfCheck['method'], string> => ({
  flow: t('真实流程'),
  inject: t('构造故障'),
  direct: t('直接调接口'),
  script: t('测试脚本'),
})

const VERDICT = (): Record<BugSelfCheck['verdict'], string> => ({
  red: t('改前如期失败'),
  green: t('改后通过'),
  fail: t('没过'),
  observe: t('观察'),
})

const WHEN = (): Record<BugSelfCheck['when'], string> => ({
  before: t('改前'),
  after: t('改后'),
  both: t('改前改后'),
})

/** 环境徽标：PIE · 地图名 / 编辑器世界 / 真机日志 */
export function envLabel(v: BugSelfCheck): string {
  const kind = v.env ? ENV()[v.env.kind] : ''
  const map =
    v.env?.map
      .split('/')
      .at(-1)
      ?.replace(/\.\w+$/, '') ?? ''
  return [kind, map].filter(Boolean).join(' · ') || '—'
}

function resultCell(v: BugSelfCheck): string {
  // red / green 本身就说了是改前还是改后，不再写一遍（Agent 没写 when 时默认是 after，会写成「改后 · 改前如期失败」）
  const head =
    v.verdict === 'red' || v.verdict === 'green'
      ? `**${VERDICT()[v.verdict]}**`
      : `${WHEN()[v.when]} · **${VERDICT()[v.verdict]}**`
  const sc = v.scenario
  const report = sc
    ? t('报告：{name} succeeded={ok}{run}', {
        name: sc.name || t('脚本'),
        ok: String(sc.succeeded),
        run: sc.run ? ` · ${sc.run}` : '',
      })
    : ''
  return [head, v.actual.trim() && `\`${v.actual.trim().replace(/`/g, "'")}\``, report].filter(Boolean).join('<br>')
}

/** 「Agent 亲手验证」一节的正文：一条一行，引用的原文在「原文」一节按编号对得上 */
export function selfChecksMd(d: Diagnosis): string {
  const list = d.selfChecks ?? []
  if (!list.length) return ''
  const rows = list.map((v) => [
    `**${v.id}**`,
    v.proves,
    envLabel(v),
    METHOD()[v.method],
    resultCell(v),
    [v.refs.join('、'), v.tools.length ? `<br>${v.tools.map((x) => `\`${x}\``).join(' ')}` : ''].join(''),
  ])
  return [
    t('它自己在现场看到的，原文面板逐字核对过（引用的编号见「原文」）。'),
    table([t('编号'), t('证明什么'), t('在哪'), t('手段'), t('结果'), t('原文')], rows),
  ].join('\n\n')
}

/** 「还没验到」一节：只有记过自证时才算（没记过的报告不出这一节，免得纯单测的 Bug 也满屏缺口） */
export function selfGapsMd(d: Diagnosis, list: Diagnosis[] = [d]): string {
  if (!(d.selfChecks ?? []).length) return ''
  const g = selfGaps(d, list)
  if (!hasGaps(g)) return t('调用栈每一跳、影响面每一条都有自证或验证记录。')
  const lines = [
    g.hops.length
      ? t('调用栈这几跳没在真实流程里走过：{hops}', {
          hops: g.hops.map((h) => `${h.id}${h.fn ? ` \`${h.fn.replace(/`/g, "'")}\`` : ''}`).join('、'),
        })
      : '',
    g.constructed.length
      ? t('出错条件是构造出来的（{ids}）：真实环境里它怎么出现的还没验证', { ids: g.constructed.join('、') })
      : '',
    g.areas.length ? t('影响面还没有验证记录：{areas}', { areas: g.areas.join('、') }) : '',
  ].filter(Boolean)
  return alert('warning', lines.map((l) => `- ${l}`).join('\n'))
}
