/**
 * 诊断报告渲染（ADR 0045、0046）。按用户 2026-11-07 确认的设计稿「诊断报告各步骤内容」排：
 * - 最上面是决策卡（bug-diagnosis-card.ts）：现在在哪一步、一句话结论、要你做什么、要注意；
 * - 然后是「这一步要审的」（main）：每一步不同，2~4 节，默认展开；
 * - 最后是「依据和背景」（background）：现象、时间线、调用路径、已排除……审阅弹窗里默认收起。
 * 同一件事只写在一处：根因全文只在根因页，方案、验证页在决策卡上引用一行。
 * 能成表的用表格，一段里写了 ①②③、1) 2)、← 链的拆成一行一条（prose），文件名、函数名补代码标记（bug-terms.ts）。
 * 小节名是界面文案，走 t()
 */
import type { BugCollect, Diagnosis, Grade } from './diagnosis-schema.ts'
import {
  blameLabel,
  cardMarkdown,
  diagnosisCard,
  earlyFiles,
  fillDiagnosis,
  type DiagnosisCard,
} from './diagnosis-card.ts'
import { causeInPlan, KIND_TEXT, logFilesOf, noFixOf, phaseOf } from './phase.ts'
import { codeTerms } from './terms.ts'
import { t } from '../i18n.ts'
import { alert, at, px, sec, table } from './md.ts'
import { fixCardParts, fixSections } from './fix-md.ts'
import { envMd, envOf } from './env.ts'
import { fileLead } from './log-watch.ts'
import { recheckMd, recheckTag } from './recheck.ts'
import { selfChecksMd, selfGapsMd } from './self-check-md.ts'
import { callTreeMd } from './call-tree-md.ts'
import { hasViews, structureMd } from './views.ts'
import { uncheckedTag } from './unchecked.ts'
import {
  attributionDiffMd,
  codeRefsMd,
  expectMd,
  fixDiffsMd,
  hitsMd,
  logBlockMd,
  outcomesMd,
  quotesMd,
  reproKindMd,
} from './quotes-md.ts'

const PHASE_LABEL = () => ({
  evidence: t('论证'),
  cause: t('根因'),
  plan: t('修复方案'),
  fix: t('修复'),
  verify: t('验证'),
})

/** 复现步骤一步一行，日志在哪、过滤条件跟在步骤后面 */
function stepsOf(c: BugCollect | undefined): string {
  if (!c) return ''
  const where = [
    c.where && t('日志在：{where}', { where: codeTerms(c.where) }),
    c.filter && t('过滤：`{filter}`', { filter: c.filter }),
  ].filter(Boolean)
  return [c.steps.map((s, i) => `${i + 1}. ${codeTerms(s)}`).join('\n'), where.map((w) => `- ${w}`).join('\n')]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * 结果怎么判：「看到 → 说明」的表，用户贴了日志时面板对上的打 ✓（bug-quotes-md.ts）；只写了一段文字的旧档案照原样显示
 */
const outcomesOf = (c: BugCollect | undefined, d?: Diagnosis) =>
  !c ? '' : c.outcomes.length ? outcomesMd(c, d) : px(c.expect)

/** 用户贴的日志：只贴了一个文件路径的写成日志文件，不当成日志正文摆成代码块 */
function userLogsOf(d: Diagnosis): string {
  const text = d.logs.trim()
  const path = fileLead(text)
  const files = [...new Set([...(path ? [path.path] : []), ...d.logFiles])]
  const rest = path ? path.rest : text
  return [
    files.length ? `${t('日志文件')}：${files.map((x) => `\`${x}\``).join('、')}` : '',
    // 日志带行号，命中日志计划的行标出编号；下面是每处出现了几次的命中表（设计稿 2026-11-10 第 3.2 节）
    rest && (path ? rest : logBlockMd(rest, d.logPlan)),
    hitsMd(d) && `**${t('日志计划命中')}**\n\n${hitsMd(d)}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 方案比较一格的记号：✓ 好、⚠ 有代价、✗ 不满足 */
const MARK: Record<Grade, string> = { good: '✓ ', cost: '⚠ ', bad: '✗ ' }

/**
 * 候选方案并排比较：一列一个方案，一行一项，空的那一项整行不摆；每格开头按 grades 带记号。
 * 选定方案写了「具体改动」时，改法和要改的文件不再在表里重复
 */
function optionsTable(d: Diagnosis): string {
  if (!d.options.length) return ''
  const head = [
    '',
    ...d.options.map((o) => `${t('方案 {id}', { id: o.id })}${o.id === d.chosen?.id ? `（${t('选定')}）` : ''}`),
  ]
  type O = Diagnosis['options'][number]
  const g = (o: O, k: keyof O['grades'], v: string) => (v.trim() && o.grades[k] ? MARK[o.grades[k]] + v : v)
  const rows: [string, (o: O) => string][] = [
    [t('做法'), (o) => o.title],
    ...(d.changes.length
      ? []
      : ([
          [t('改法'), (o: O) => o.change],
          [t('要改的文件'), (o: O) => o.files.map((f) => `\`${f}\``).join('<br>')],
        ] as [string, (o: O) => string][])),
    [t('修得全'), (o) => g(o, 'covers', o.covers)],
    [t('漏了'), (o) => g(o, 'misses', o.misses)],
    [t('修改面'), (o) => g(o, 'surface', o.surface)],
    [t('风险'), (o) => g(o, 'risk', o.risk)],
    [t('契合'), (o) => g(o, 'fit', o.fit)],
    [t('可验证'), (o) => g(o, 'verifiable', o.verifiable)],
  ]
  return table(
    head,
    rows
      .filter(([, get]) => d.options.some((o) => get(o).trim()))
      .map(([k, get]) => [`**${k}**`, ...d.options.map((o) => get(o))]),
  )
}

/** 为什么不是别的（用户 2026-12-03 定）：已排除的假设和 excluded 单列一节，不混在根因里 */
function ruledOutMd(d: Diagnosis): string {
  return [
    table(
      [t('怀疑过'), t('依据')],
      d.hypotheses.filter((h) => h.status === 'excluded').map((h) => [h.id ? `${h.id} ${h.text}` : h.text, h.basis]),
    ),
    px(d.excluded),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * 证据链：一步一行的表（步骤、证据、原文编号），和卡片上的因果链按编号对上；只有一段文字的旧档案照原样显示。
 * brief 时不重复每一步的说法（卡片上已经画了，用户 2026-12-03 报两处一字不差）
 */
function chainOf(d: Diagnosis, brief = false): string {
  if (!d.chain.length) return px(d.evidence)
  const name = { trigger: t('触发'), link: t('中间'), fault: t('出错点'), symptom: t('现象') }
  const lack = (['trigger', 'fault', 'symptom'] as const).filter((s) => !d.chain.some((x) => x.step === s))
  const step = (x: Diagnosis['chain'][number], i: number) => `${i + 1} ${(x.label ?? '').trim() || name[x.step]}`
  const refs = (x: Diagnosis['chain'][number]) => x.refs.map((r) => `**${r}**`).join('、')
  return [
    brief
      ? // 一条都没引原文编号时不留一列「—」
        d.chain.some((x) => x.refs.length)
        ? table(
            [t('步骤'), t('证据'), t('原文')],
            d.chain.map((x, i) => [step(x, i), x.proof, refs(x)]),
          )
        : table(
            [t('步骤'), t('证据')],
            d.chain.map((x, i) => [step(x, i), x.proof]),
          )
      : table(
          [t('步骤'), t('这一步'), t('证据'), t('原文')],
          d.chain.map((x, i) => [step(x, i), x.text, x.proof, refs(x)]),
        ),
    lack.length && alert('caution', t('证据链缺了：{steps}', { steps: lack.map((s) => name[s]).join('、') })),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 关键代码：面板从工作区读出来的那几行（snippet），行号从真实行开始，出错那行标出来 */
function codeOf(d: Diagnosis, snippet?: string): string {
  // 新写法：多段代码，交报告时取的快照（bug-quotes.ts），行内高亮
  if (d.codeRefs.length) return codeRefsMd(d)
  const r = d.codeRef
  if (!r?.file) return ''
  const loc = `${t('出错位置')}：${at(r.file, r.mark ?? r.start)}`
  if (!snippet) return loc
  const lang = /\.([A-Za-z0-9]+)$/.exec(r.file)?.[1]?.toLowerCase() || 'text'
  const fence = snippet.includes('```') ? '~~~~' : '```'
  return `${loc}\n\n${fence}${lang} start=${r.start}${r.mark ? ` mark=${r.mark}` : ''}\n${snippet.replace(/\n$/, '')}\n${fence}`
}

/** 具体改动：一个文件一行写改什么；没写 changes 的旧档案是修法一段文字加文件列表 */
function changesOf(d: Diagnosis): string {
  if (d.changes.length)
    return table(
      [t('文件'), t('改什么')],
      d.changes.map((c) => [`${at(c.file)}${c.isNew ? ` **${t('新增')}**` : ''}`, c.what]),
    )
  return [px(d.fix), d.files.map((f) => `- \`${f}\``).join('\n')].filter(Boolean).join('\n\n')
}

export interface DiagnosisViewOpts {
  /** 引入点写不写作者（设置里的开关） */
  author?: boolean
  /** 全部版本：算「交报告前已改动的文件」、快速级别合成的一版、第几轮 */
  list?: Diagnosis[]
  /** 关键代码那几行（审阅弹窗从工作区读来） */
  snippet?: string
  /** 对话目前实际改动的文件：验证页和方案对比 */
  changed?: string[]
}

export interface DiagnosisView {
  card: DiagnosisCard
  /** 这一步要审的 */
  main: string
  /** 依据和背景（### 小节） */
  background: string
}

export function diagnosisView(d: Diagnosis, prev?: Diagnosis, opts: DiagnosisViewOpts = {}): DiagnosisView {
  fillDiagnosis(d)
  if (prev) fillDiagnosis(prev)
  opts.list?.forEach(fillDiagnosis)
  const phase = phaseOf(d)
  // 快速级别根因和方案合成的一版：根因那几节也是这一版要审的
  const withCause = !!opts.list && causeInPlan(d, opts.list)
  const base = diagnosisCard(d, opts)
  // 修复这一步：一句话写按哪个方案改的，胶囊和要注意按实际改动算（bug-fix-md.ts）
  const fixed = phase === 'fix' ? fixCardParts(d, opts.list ?? [d]) : undefined
  // 面板复核回归测试的胶囊（分析稿 B9）在修复这一步也要留着：fixed.tags 会换掉通用的那几个
  const re = recheckTag(d)
  const card = fixed
    ? {
        ...base,
        ...fixed,
        // 没通过核对的胶囊在修复这一步也要留着（fixed.tags 会换掉通用的那几个）
        tags: [...uncheckedTag(d), ...fixed.tags, ...(re ? [re] : [])],
        attention: [...base.attention, ...fixed.attention].slice(0, 3),
      }
    : base
  const stance = { adopted: t('已采纳'), explained: t('已解释'), disagree: t('不同意'), used: t('已用上') }
  const answers = prev
    ? d.answers
        .map((a) => {
          const how0 = a.stance ? `（**${stance[a.stance]}**）` : ''
          // 编号 0 是上一版的整体意见（摸底报告第 2 条）
          if (a.id === 0 && prev.overall.trim())
            return `0. **${t('整体意见')}**：${prev.overall.trim()}\n   - ${t('回答')}${how0}：${codeTerms(a.answer.trim())}`
          const n = prev.notes.find((x) => x.id === a.id)
          if (!n) return ''
          const quote = n.quote ? `「${n.quote.replace(/\s+/g, ' ').slice(0, 120)}」` : ''
          const how = a.stance ? `（**${stance[a.stance]}**）` : ''
          return `${a.id}. **${KIND_TEXT[n.kind]}**${quote}：${n.comment.trim()}\n   - ${t('回答')}${how}：${codeTerms(a.answer.trim())}`
        })
        .filter(Boolean)
        .join('\n')
    : ''
  // 调用栈画成树（设计稿 2026-11-13）：日志点、假设挂在各自那一跳上，方案页标出各方案改在哪（call-tree-md.ts）
  const stack = callTreeMd(d, opts.list ?? [d])
  // 写了时序图、类图或架构页时，调用栈那一节换成「功能结构」四个页签（设计稿 2026-11-18 第 2 节，views.ts）
  const structSec = (title: string, level?: number) =>
    hasViews(d) ? sec(t('功能结构'), structureMd(d, stack), level) : sec(title, stack, level)
  const kindText = { event: t('事件'), state: t('状态'), change: t('变更') }
  const timeline = table(
    [t('时间'), t('类别'), t('来源'), t('内容')],
    d.timeline.map((x) => [x.at, kindText[x.kind], x.source, x.abnormal ? `**${t('异常')}** ${x.text}` : x.text]),
  )
  const a = d.attribution
  const by = [opts.author === false ? '' : a?.author, a?.date].filter(Boolean).join('，')
  const attribution = a
    ? [
        a.change || a.title
          ? t('引入于 {change}{title}{by}', {
              change: a.change ? `\`${a.change}\`` : '',
              title: a.title ? `《${a.title}》` : '',
              by: by ? `（${by}）` : '',
            })
          : '',
        t('责任类别：{c}；依据：{how}；把握：{conf}', {
          c: `**${blameLabel(a.category)}**`,
          how: { blame: t('逐行追溯'), bisect: t('二分定位'), diff: t('对比前一版'), log: t('日志'), none: t('无') }[
            a.how
          ],
          conf: `**${{ high: t('高'), medium: t('中'), low: t('低') }[a.confidence]}**`,
        }),
        px(a.note),
        attributionDiffMd(a.diff),
      ]
        .filter(Boolean)
        .join('\n\n')
    : ''
  const consistency = table(
    [t('现象'), t('怎么解释')],
    d.consistency.map((x) => [x.observation, x.explanation || `**${t('解释不了')}**`]),
  )
  // 已证实、待验证加粗：表里一眼看出哪条成立、哪条还悬着；已排除的保持普通字。
  // 第 2 轮起多一列「这轮变化」：和上一份的假设表比，不用 Agent 另写
  const hypoText = { confirmed: `**${t('已证实')}**`, excluded: t('已排除'), open: `**${t('待验证')}**` }
  const before = new Map((prev?.hypotheses ?? []).filter((h) => h.id).map((h) => [h.id, h.status]))
  const moved = d.hypotheses.some((h) => h.id && before.has(h.id) && before.get(h.id) !== h.status)
  const delta = (h: Diagnosis['hypotheses'][number]) => {
    const was = h.id ? before.get(h.id) : undefined
    if (!h.id || !prev?.hypotheses.length) return ''
    if (!was) return t('新增')
    return was === h.status
      ? ''
      : t('{from} → {to}', { from: hypoText[was].replace(/\*/g, ''), to: hypoText[h.status] })
  }
  const showDelta = moved || (!!prev?.hypotheses.length && d.hypotheses.some((h) => h.id && !before.has(h.id)))
  const hypotheses = table(
    showDelta ? [t('假设'), t('结论'), t('这轮变化'), t('依据')] : [t('假设'), t('结论'), t('依据')],
    d.hypotheses.map((h) => {
      const name = h.id ? `${h.id} ${h.text}` : h.text
      const row = [h.status === 'excluded' ? `~~${name}~~` : name, hypoText[h.status]]
      return showDelta ? [...row, delta(h), h.basis] : [...row, h.basis]
    }),
  )
  const impact = [
    table(
      [t('影响面'), t('怎么受影响'), t('怎么验证')],
      d.impact.map((x) => [x.area, x.effect, x.verify]),
    ),
    px(d.verify),
  ]
    .filter(Boolean)
    .join('\n\n')
  const chosen = d.chosen
    ? [
        d.chosen.why && `**${t('为什么选方案 {id}', { id: d.chosen.id })}**：${codeTerms(d.chosen.why)}`,
        d.chosen.whyNotOthers && `**${t('为什么不选别的')}**：${codeTerms(d.chosen.whyNotOthers)}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : ''
  const logPlan = table(
    [t('编号'), t('位置'), t('打什么'), t('区分哪个假设')],
    d.logPlan.map((l) => [
      l.id,
      `${at(l.file, l.line)}${l.fn ? ` \`${l.fn}\`` : ''}`,
      l.print.includes('`') ? l.print : `\`${l.print}\``,
      l.hypothesis,
    ]),
  )
  const rootTitle = d.confirmed ? t('根因（已证实）') : t('根因（假设，还没证实）')
  const root = [px(d.rootCause), codeOf(d, opts.snippet)].filter(Boolean).join('\n\n')
  const location = px(d.location)
  const r = (phase === 'verify' && d.result) || undefined
  const result = r
    ? [
        table(
          ['', t('输出')],
          [
            [`**${t('改前')}**`, r.reproBefore],
            [`**${t('改后')}**`, r.reproAfter],
          ].filter(([, v]) => v.trim()),
        ),
        table(
          [t('影响面'), t('怎么验证'), t('结果')],
          r.impactChecks.map((x) => [x.area, x.command, x.output || `**${t('没测')}**`]),
        ),
        r.regressionTests.length &&
          `**${t('回归测试')}**：\n${r.regressionTests.map((x) => `- ${codeTerms(x)}`).join('\n')}`,
        r.runs && `**${t('跑了几次')}**：${r.runs}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : ''
  const early = earlyFiles(d, opts.list)
  const earlySec = sec(
    t('交报告前已改动的文件'),
    alert(
      'caution',
      early.length ? [t('这些文件不在你同意过的范围里：'), ...early.map((f) => `- \`${f}\``)].join('\n') : '',
    ),
  )
  // 拿到上一轮的日志后又交的论证：next 写的是「上一轮日志看到了什么、为什么没能定论」（交报告时面板核对过），放在最前面
  const again = phase === 'evidence' && !!prev && phaseOf(prev) === 'evidence' && prev.status === 'answered'
  const head = [sec(t('你贴的日志'), userLogsOf(d)), sec(t('回答你的意见'), answers)]
  // 原文引用：日志、命令输出、描述，正文和证据链按编号引用
  const quotes = quotesMd(d)
  const repro = [reproKindMd(d), px(d.repro)].filter(Boolean).join('\n\n')
  const bg = (title: string, body: string) => sec(title, body, 3)
  const temp = logFilesOf(opts.list ?? [d])

  let main: string[]
  let back: string[]
  if (phase === 'evidence' && d.awaiting) {
    main = [
      ...head,
      sec(t('怎么复现'), stepsOf(d.awaiting.collect ?? d.collect)),
      sec(t('加好的日志'), d.awaiting.added.map((x) => `- ${codeTerms(x)}`).join('\n')),
      structSec(t('调用路径和日志点')),
      sec(t('结果怎么判'), outcomesOf(d.awaiting.collect?.outcomes.length ? d.awaiting.collect : d.collect, d)),
    ]
    back = [
      bg(t('假设'), hypotheses),
      bg(t('日志计划'), logPlan),
      bg(t('现象'), px(d.symptom)),
      bg(t('位置'), location),
    ]
  } else if (phase === 'evidence') {
    main = [
      ...head,
      again ? sec(t('上一轮日志说明了什么'), px(d.next)) : '',
      structSec(t('调用路径和日志点')),
      sec(t('假设'), hypotheses),
      sec(t('日志计划'), logPlan),
      sec(t('怎么复现'), stepsOf(d.collect)),
      sec(t('结果怎么判'), outcomesOf(d.collect, d)),
      sec(t('Agent 亲手验证'), selfChecksMd(d)),
      sec(t('原文'), quotes),
      earlySec,
    ]
    back = [
      again ? '' : bg(t('下一步'), px(d.next)),
      bg(t('现象'), px(d.symptom)),
      bg(t('复现'), repro),
      bg(t('位置'), location),
      bg(t('时间线'), timeline),
      bg(t('证据链'), chainOf(d)),
      bg(rootTitle, px(d.rootCause)),
      bg(t('已排除'), px(d.excluded)),
    ]
  } else if (phase === 'cause' || withCause) {
    main = [
      ...head,
      // 用户 2026-12-03 定：卡片上是白话结论、因果链和「你要做什么」（不用改代码时），这里只放技术结论、
      // 每一步的证据和「为什么不是别的」，不再重说一遍；其余的依据收进「依据和背景」
      sec(rootTitle, root),
      sec(t('每一步的证据'), chainOf(d, true)),
      sec(t('为什么不是别的'), ruledOutMd(d)),
      structSec(t('调用栈')),
      sec(t('Agent 亲手验证'), selfChecksMd(d)),
      ...(withCause
        ? [
            sec(t('候选方案'), d.options.length > 1 ? optionsTable(d) : ''),
            sec(t('为什么选这个方案'), chosen),
            sec(t('具体改动'), changesOf(d)),
            sec(t('影响面和验证'), impact),
            sec(t('影响和风险'), alert('warning', px(d.risk))),
          ]
        : noFixOf(d)
          ? []
          : // 提前写好的修法只是草案，这一版只确认根因：只留一行提示，不摆出来（实测用户以为点「同意根因」就开始修）
            [d.options.length || d.fix.trim() ? t('已经想好修法，同意根因后单独交一版方案给你确认。') : '']),
      earlySec,
    ]
    back = [
      bg(t('期望和实际'), expectMd(d)),
      bg(t('原文'), quotes),
      bg(t('根因怎么解释每一条现象'), consistency),
      bg(t('引入点'), attribution),
      bg(t('现象'), px(d.symptom)),
      bg(t('复现'), repro),
      bg(t('时间线'), timeline),
      bg(t('位置'), location),
      bg(t('假设'), hypotheses),
    ]
  } else if (phase === 'plan') {
    main = [
      ...head,
      sec(t('候选方案'), optionsTable(d)),
      structSec(t('改在调用栈的哪里')),
      sec(t('为什么选这个方案'), chosen),
      sec(t('具体改动'), changesOf(d)),
      sec(t('影响面和验证'), impact),
      sec(t('影响和风险'), alert('warning', px(d.risk))),
      earlySec,
    ]
    back = [bg(rootTitle, root), bg(t('证据链'), chainOf(d)), bg(t('原文'), quotes), bg(t('引入点'), attribution)]
  } else if (phase === 'fix') {
    const fix = fixSections(d, opts.list ?? [d])
    // 面板复核放在长长的代码 diff 前面（fix.main 最后一节是改动的代码），不然要翻到底才看得到
    // 自证和缺口（ADR 0092）也放在 diff 前面：用户确认修复时要知道哪些它亲手验过、哪些还没验到
    main = [...head, ...fix.main.slice(0, -1), ...selfSecs(d, opts.list), recheckMd(d), ...fix.main.slice(-1), earlySec]
    back = [...fix.background, bg(t('原文'), quotes)]
  } else {
    // 验证页只问缺口（ADR 0092）：还没验到的放最前，已经亲手验过的收进「依据和背景」
    main = [
      ...head,
      sec(t('还没验到'), selfGapsMd(d, opts.list ?? [d])),
      sec(t('自测结果'), result),
      recheckMd(d),
      sec(t('出错点修前修后'), fixDiffsMd(d)),
      sec(t('你来验证'), stepsOf(d.collect)),
      sec(t('看到什么算修好了'), outcomesOf(d.collect)),
      // 改了哪些代码、为什么这么改在「修复」那一步（同一件事只写在一处）；旧报告没有修复这一步的照旧列文件
      opts.list?.some((x) => phaseOf(x) === 'fix')
        ? sec(t('改动的文件'), t('改了哪些代码、为什么这么改，点上面阶段条的「修复」查看。'))
        : sec(t('改动的文件'), d.files.map((f) => `- \`${f}\``).join('\n')),
      sec(
        t('收尾时会做什么'),
        temp.length
          ? t('删掉加在这些文件里的 `[排查-` 临时日志：{files}；修改里必要的正式日志保留。', {
              files: temp.map((f) => `\`${f}\``).join('、'),
            })
          : '',
      ),
      earlySec,
    ]
    back = [bg(rootTitle, root), structSec(t('调用栈'), 3), bg(t('原文'), quotes), bg(t('引入点'), attribution)]
    back.unshift(bg(t('Agent 亲手验证'), selfChecksMd(d)))
  }
  // 环境由面板采集（分析稿 B4），每一步的「依据和背景」最后都带：旧报告没有就不出这一节
  back.push(bg(t('环境（面板自动采集）'), envMd(envOf(d, opts.list), { author: opts.author })))
  return {
    card,
    main: main.filter(Boolean).join('\n\n'),
    background: back.filter(Boolean).join('\n\n'),
  }
}

/** 修复页的「Agent 亲手验证」「还没验到」两节（ADR 0092） */
const selfSecs = (d: Diagnosis, list?: Diagnosis[]) => [
  sec(t('Agent 亲手验证'), selfChecksMd(d)),
  sec(t('还没验到'), selfGapsMd(d, list ?? [d])),
]

/** 整份报告一段 Markdown（决策卡 + 这一步要审的 + 依据和背景） */
export function diagnosisMarkdown(d: Diagnosis, prev?: Diagnosis, opts: DiagnosisViewOpts = {}): string {
  const v = diagnosisView(d, prev, opts)
  return [
    `## ${t('结论')}\n${cardMarkdown(v.card, PHASE_LABEL()[phaseOf(d)])}`,
    v.main,
    v.background && `## ${t('依据和背景')}\n\n${v.background}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
