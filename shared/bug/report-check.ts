/**
 * 交诊断报告前的核对（ADR 0046 第 8 条）：按阶段、按级别查档案里缺什么。只查结构齐不齐，内容对不对靠用户确认和评审。
 * 缺的一次列全（docs/lessons/bug-report-checks.md）：档案字段先用 update_bug_case 记、再用 submit_diagnosis 交，
 * 每退回一次就是两次调用，一处一处退会来回好几轮。纯函数；都是交给 Agent 的话，不翻译
 */
import { TEMP_LOG } from './cleanup.ts'
import type { BugCase, BugLevel, BugPhase, Diagnosis } from './diagnosis-schema.ts'
import {
  causeAgreed,
  fixApproved,
  inputPhase,
  lastFix,
  normPath,
  PHASE_TEXT,
  phaseOf,
  planApproved,
  revOf,
} from './phase.ts'
import { stackProblem } from './stack-check.ts'
import { viewsProblem } from './views.ts'

/**
 * 缺的一处：full 是退回时的说法（怎么写、为什么）；brief 只点字段名，给 update_bug_case 的返回用——
 * 查的过程中一轮要记好几次，每次都带一整份写法太占上下文，写法在字段说明里已经有
 */
type Lack = { brief: string; full: string }
/** 写了、但写得不对的：两处都说全文；空着的才用短说法 */
const lackOf = (full: string, empty = false, brief = ''): Lack[] =>
  full ? [{ brief: empty && brief ? brief : full, full }] : []

export type ReportCheck = {
  phase: BugPhase
  /** 流程还没走到这一步（在等用户、前一个阶段没确认）：补字段没有用，只说这一句 */
  stop: string
  /** 档案里缺的、要改的：一处一项，全部列出来 */
  lack: Lack[]
  /** 用户的意见还没逐条回应：写在 submit_diagnosis 的 answers 里，不进档案，所以和 lack 分开 */
  answers: string
}

const LEVEL_TEXT: Record<BugLevel, string> = {
  quick: '快速',
  standard: '标准',
  deep: '深入',
}

/** 责任在某次代码改动上的几类：要给出提交和提交人 */
const BLAME_BY_CHANGE = ['current', 'recent', 'legacy']

const ATTRIBUTION_NEED =
  'attribution 要写版本归因：引入点（提交 / CL / rev、作者、日期、标题）、怎么确定的（how）和责任类别（category）；查不到写 category: unknown，note 写试过什么、还缺什么。'

/** 按级别要的几项太多时的退路：降级也是档案字段 */
const CAN_LOWER = '觉得这个 Bug 没这么复杂，可以把 level 降成 quick 并在 levelNote 写理由（用户审阅时看得到）。'

/**
 * 论证的假设表：至少两个（含已排除的，只列一个就是只盯眼前那一处），待验证的要有编号，好和日志计划对上。
 * 用户 2026-11-06 报一个 Bug 来回加了七八轮日志，每轮一两处：一轮要把所有待验证的假设都覆盖到
 */
function hypothesisLack(c: BugCase): string[] {
  if (c.hypotheses.length < 2)
    return ['hypotheses 至少两个候选假设（沿调用栈每个能让结果走偏的分叉都想一遍，已排除的也列上并写依据）']
  if (c.hypotheses.some((h) => h.status === 'open' && !h.id.trim()))
    return ['hypotheses 里待验证的假设要写 id（H1、H2…），日志计划按编号对上']
  if (!c.hypotheses.some((h) => h.status === 'open'))
    return ['hypotheses 里没有待验证的假设：都排除或证实了就不用再加日志，交 phase: cause；还有怀疑的标 open']
  return []
}

/** 日志计划的 hypothesis 里写的编号：「H1、H2」「H1：单位混用」都认 */
const idsIn = (s: string) => s.toUpperCase().split(/[\s,，、/;；:：]+/)

/** 待验证、但日志计划里没有一处写它编号的假设 */
const uncovered = (c: BugCase) =>
  c.hypotheses
    .filter((h) => h.status === 'open' && h.id.trim())
    .map((h) => h.id.trim())
    .filter((id) => !c.logPlan.some((l) => idsIn(l.hypothesis).includes(id.toUpperCase())))

/** 上一版是用户按日志计划复现、贴回了日志的论证：再交论证就是又一轮，next 要写这一轮的（和上一版一样算没写） */
const againAfterLogs = (list: Diagnosis[]) => {
  const prev = list.at(-1)
  return !!prev && phaseOf(prev) === 'evidence' && prev.status === 'answered'
}

/**
 * logPlan、collect 每一轮都不一样，档案里留着的上一轮的不能拿来顶：要这一轮写过才算——
 * 上次交成功以后用 update_bug_case 记过（noted），或者这次直接带来的（旧会话的写法）。
 * 用户只是对同一阶段的上一份提问、补充（没推翻）时还是那一轮，没改就照旧用
 */
function wrote(
  k: 'logPlan' | 'collect',
  c: BugCase,
  input: Record<string, unknown>,
  phase: BugPhase,
  list: Diagnosis[],
) {
  if (input[k] !== undefined || c.noted.includes(k)) return true
  const prev = list.at(-1)
  if (!prev || phaseOf(prev) !== phase) return false
  return prev.status === 'pending' || (prev.status === 'questioned' && prev.intent !== 'reject')
}

/** 档案里有、但是上一轮的：说清楚，不然它看着档案里明明记过，会以为面板弄丢了 */
const LAST_ROUND = '（档案里那一份是上一轮的，这一轮的要重新记）'

/** 论证：日志计划、复现步骤、每种结果说明什么 */
function evidenceLack(c: BugCase, input: Record<string, unknown>, list: Diagnosis[]): string {
  const lack: string[] = []
  if (!c.symptom.trim()) lack.push('symptom（现象）')
  lack.push(...hypothesisLack(c))
  if (!wrote('logPlan', c, input, 'evidence', list) || !c.logPlan.length)
    lack.push(`logPlan（这一轮要加的临时日志，每处写 file、print、hypothesis）${c.logPlan.length ? LAST_ROUND : ''}`)
  else {
    if (c.logPlan.some((l) => !l.file.trim() || !l.print.trim() || !l.hypothesis.trim()))
      lack.push('logPlan 每一处都要写 file（加在哪）、print（打什么）和 hypothesis（对应的假设编号，或「路标」）')
    // 实跑 F9：print 写成了描述，打出来的日志和计划对不上，命中表也算不出来
    const loose = c.logPlan.filter((l) => l.print.trim() && !l.print.includes(TEMP_LOG)).map((l) => l.id || l.file)
    if (loose.length)
      lack.push(
        `logPlan 的 print 写要加的那一行语句原文，以 [排查-<主题>] L<n> 开头（${loose.join('、')} 没有）：面板按前缀和编号在用户贴的日志里数出现了几次`,
      )
    const bare = uncovered(c)
    if (bare.length)
      lack.push(
        `这几个待验证的假设没有日志能判真假：${bare.join('、')}（logPlan 的 hypothesis 写上编号；一轮就把每个假设都覆盖到，不留到下一轮）`,
      )
  }
  if (againAfterLogs(list) && (!c.next.trim() || c.next.trim() === list.at(-1)!.next.trim()))
    lack.push('next（又一轮论证：上一轮的日志看到了什么、为什么没能定论、新假设从哪来）')
  const collect = wrote('collect', c, input, 'evidence', list) ? c.collect : undefined
  if (!collect?.steps.length) lack.push(`collect.steps（怎么复现）${c.collect?.steps.length ? LAST_ROUND : ''}`)
  // 实跑 F10：outcomes 空着、expect 写「见 outcomes」也放过了，用户复现完不知道怎么对
  if ((collect?.outcomes.length ?? 0) < 2)
    lack.push('collect.outcomes 至少两项（每种结果说明什么：看到 A 是哪个假设、看到 B 是哪个；能核对的写 match）')
  return lack.length
    ? `论证这一版还缺：${lack.join('；')}。还没定论就按这个交，用户同意后加日志、复现；根因已经证实就交 phase: cause。`
    : ''
}

/**
 * 一句白话结论（用户 2026-12-03 定：报告第一句要让人一读就懂）：根因那一版必填，不带代码名、不写长句。
 * 只查写法，不评内容
 */
export function gistProblem(c: Pick<BugCase, 'gist'>): string {
  const g = c.gist.trim()
  if (!g)
    return 'gist 要写一句白话结论（60 字以内）：不写代码名、资源名、标志位，读完就知道哪坏了、为什么坏、用户看到什么。例：「旧客户端包里壁炉缺了 4 个色槽的材质，换色整批失败，所以颜色不变、按钮也选不上。」技术细节留在 rootCause 和 chain。'
  if (g.includes('`'))
    return 'gist 是给人一读就懂的白话结论，不放反引号里的代码名、资源名：把它们换成说法（「壁炉的 4 个色槽」「换色函数」），具体名字写进 rootCause 和 chain 的 sub。'
  if ([...g].length > 80)
    return `gist 写了 ${[...g].length} 个字，太长了：只留一句（60 字以内），哪坏了、为什么坏、用户看到什么；细节写进 rootCause 和 chain。`
  return ''
}

/** 版本归因：没写、或写了代码改动引入的却没说是谁提交的 */
function attributionProblem(c: BugCase): string {
  const a = c.attribution
  if (!a || (a.category === 'unknown' && !a.note.trim())) return ATTRIBUTION_NEED
  // 是代码改动引入的就要说清是谁提交的（用户 2026-11-10 定）；Git 里写了提交号面板会自己取，这里只拦两样都没有的
  if (BLAME_BY_CHANGE.includes(a.category) && !a.change.trim() && !a.author.trim())
    return 'attribution 的责任类别是代码改动（current / recent / legacy），要写引入的那次提交（change：提交号 / CL / rev）和提交人（author，照版本记录原文）；项目没有版本管理、查不到就把 category 写成 unknown，note 写试过什么。'
  return ''
}

/** 根因：证据链三环、引入点；标准以上要变更时间线和一致性，深入要两个假设。调用栈由 stackProblem 查，这里不重复说 */
function causeLack(c: BugCase): Lack[] {
  const out: Lack[] = []
  const need: [string, boolean][] = [
    ['symptom（现象）', !!c.symptom.trim()],
    ['evidence（证据链）', !!c.evidence.trim()],
    ['rootCause（根因）', !!c.rootCause.trim()],
  ]
  const empty = need.filter(([, ok]) => !ok).map(([label]) => label)
  // 排在根因几条的最前面：真没证实就该换一个阶段交，后面几条都不用补
  if (!c.confirmed)
    out.push(
      ...lackOf(
        '根因还没证实（confirmed 是 false）：交 phase: evidence，写这一轮要加的日志，用户复现贴日志后再分析。已经用日志或测试证实、只是没记的，把 confirmed 记成 true。',
      ),
    )
  if (empty.length) out.push({ brief: empty.join('、'), full: `根因这一版缺这些小节：${empty.join('、')}。` })
  out.push(
    ...lackOf(gistProblem(c), !c.gist.trim(), 'gist（一句白话结论）'),
    ...lackOf(attributionProblem(c), !c.attribution, 'attribution（引入点、责任类别）'),
  )
  if (!c.rating)
    out.push({
      brief: 'rating（根因评级和把握）',
      full: 'rating 要写根因评级：tier（low 低级：粗心疏漏；mid 中级：逻辑和边界；high 高级：设计、并发、跨模块）和 percent（对根因的把握，0–100 的整数），why 用一句话说依据。',
    })
  const full = c.level !== 'quick'
  const lack: string[] = []
  if (full && !c.timeline.some((x) => x.kind === 'change'))
    lack.push('timeline 里至少一条 kind: change 的变更时间线（从以前好过到现在变了什么）')
  if (full && !c.consistency.length) lack.push('consistency（根因怎么解释现象的每一条）')
  if (c.level === 'deep' && c.hypotheses.length < 2)
    lack.push('hypotheses 至少两个假设（已证实 / 已排除 / 待验证，各自依据）')
  if (lack.length)
    out.push({ brief: lack.join('；'), full: `${LEVEL_TEXT[c.level]}级别的根因还缺：${lack.join('；')}。${CAN_LOWER}` })
  return out
}

/** 修复方案：修法、文件、验证计划；标准以上要影响面和两个方案。快速级别可以把根因合成一版交，根因那一节照样要齐 */
function planLack(c: BugCase, list: Diagnosis[]): Lack[] {
  const out = causeAgreed(list)
    ? []
    : causeLack(c).map((x, i) =>
        i ? x : { ...x, full: `快速级别把根因和修复方案合成一版交，根因那一节也要齐：${x.full}` },
      )
  const need: [string, boolean][] = [
    ['fix 或 options + chosen（修复方案）', !!c.fix.trim() || !!c.chosen?.id],
    ['verify（验证计划）', !!c.verify.trim()],
  ]
  const empty = need.filter(([, ok]) => !ok).map(([label]) => label)
  if (empty.length) out.push({ brief: empty.join('、'), full: `修复方案缺这些小节：${empty.join('、')}。` })
  if (!c.files.map(normPath).filter(Boolean).length)
    out.push({
      brief: 'files（要改的文件）',
      full: 'files 要写方案里要改的文件（相对项目根）：确认后只放行这些文件，收尾时实际改动也按它核对。',
    })
  const full = c.level !== 'quick'
  const lack: string[] = []
  if (full && !c.impact.length) lack.push('impact（影响面：每条写怎么受影响、怎么验证）')
  if (full && c.options.length < 2) lack.push('options 至少两个有实质区别的修法（五项比较）')
  if (c.options.length && !c.options.some((o) => o.id && o.id === c.chosen?.id))
    lack.push('chosen.id 要对上 options 里的一个方案')
  if (c.options.length && !c.chosen?.why.trim()) lack.push('chosen.why（为什么选它）')
  if (c.options.length >= 2 && !c.chosen?.whyNotOthers.trim()) lack.push('chosen.whyNotOthers（为什么不选别的）')
  if (c.options.length === 1 && !c.chosen?.whyNotOthers.trim())
    lack.push('chosen.whyNotOthers（只有一个方案时写为什么没有别的合理修法）')
  if (lack.length)
    out.push({
      brief: lack.join('；'),
      full: `${LEVEL_TEXT[c.level]}级别的修复方案还缺：${lack.join('；')}。${CAN_LOWER}`,
    })
  return out
}

/** 修复：changes 一个文件一项，写改了什么、为什么（实际改了哪些文件交报告时按 diff 核对） */
function fixLack(c: BugCase): string {
  if (!c.changes.length)
    return 'changes 要写这次实际改了的每个文件（含测试）：what 改了什么，why 为什么这么改，用户对着代码看。'
  const bad = c.changes
    .filter((x) => !x.file.trim() || !x.what.trim() || !x.why.trim())
    .map((x) => x.file || '（没写 file）')
  return bad.length
    ? `changes 里这几项缺 file、what 或 why：${bad.join('、')}。每个改了的文件都写清改了什么、为什么这么改。`
    : ''
}

/** 验证：写清用户怎么验证；修完的结果要先记进档案 */
function verifyLack(c: BugCase, input: Record<string, unknown>, list: Diagnosis[]): string {
  const lack: string[] = []
  const collect = wrote('collect', c, input, 'verify', list) ? c.collect : undefined
  if (!collect?.steps.length) lack.push(`collect.steps（用户怎么复现验证）${c.collect?.steps.length ? LAST_ROUND : ''}`)
  if (!collect?.expect.trim() && !collect?.outcomes.length) lack.push('collect.outcomes（看到什么算修好了）')
  if (!c.result?.regressionTests.length)
    lack.push(
      '先用 update_bug_case 的 result 记下修完的结果（regressionTests 回归测试、impactChecks 影响面逐条的验证）',
    )
  return lack.length ? `验证这一版还缺：${lack.join('；')}。` : ''
}

/** 这个阶段现在能不能交：前一步没确认就先走前一步，补字段没有用 */
function flowStop(phase: BugPhase, c: BugCase, list: Diagnosis[]): string {
  // 快速级别可以把根因和方案合成一版交，用户确认这一版就同时同意了根因
  if (phase === 'plan' && !causeAgreed(list) && c.level !== 'quick')
    return '还没有用户同意的根因：先交 phase: cause（论证还没定论交 phase: evidence），用户同意根因后再交修复方案。快速级别（必现、读代码就能定、改一个文件）可以用 update_bug_case 把 level 记成 quick，根因和修复方案合成一版交 phase: plan。'
  if (phase === 'fix' && !planApproved(list))
    return '还没有用户确认的修复方案：先交 phase: plan，用户确认之后再改代码、交修复。'
  if (phase !== 'verify') return ''
  if (!planApproved(list)) return '还没有用户确认的修复方案：先交 phase: plan，用户确认、修完之后再交验证。'
  if (fixApproved(list)) return ''
  return lastFix(list)?.status === 'pending'
    ? `第 ${revOf(lastFix(list)!)} 版的修复还在等用户确认，不要交验证：结束这一轮，等用户看完代码。`
    : '修完要先交 phase: fix 请用户看改了哪些代码、为什么这么改，用户确认修复之后再交验证。'
}

/** 用户标的疑问、补充还没逐条回应的 */
function unanswered(prev: Diagnosis | undefined, answers: { id: number }[]): string {
  if (prev?.status !== 'questioned') return ''
  const answered = new Set(answers.map((a) => a.id))
  // 补充信息也要回应（用户 2026-11-13 定）：写用在哪、对结论有没有影响，不能只「用进报告」悄悄带过
  const left = prev.notes.filter((n) => !answered.has(n.id)).map((n) => n.id)
  // 整体意见算编号 0（摸底报告第 2 条）：只认用户在报告上写的，父对话发来的话不在这里，不能拿来顶替
  if (prev.overall.trim() && !answered.has(0)) left.unshift(0)
  return left.length
    ? `用户对第 ${revOf(prev)} 版的这几条意见还没回应：${left.map((x) => (x ? x : '0（整体意见）')).join('、')}。submit_diagnosis 的 answers 里按编号逐条写：查了什么、结论、补了什么证据或改了哪一节；补充信息写 stance: used，说明用在哪、对结论有没有影响。只回应用户在报告上写的，父对话发来的话不算用户的意见。`
    : ''
}

/** 交上来的一版（或现在的草稿）能不能交、还缺什么 */
export function checkReport(
  c: BugCase,
  list: Diagnosis[],
  answers: { id: number; answer: string }[] = [],
  input: Record<string, unknown> = {},
  /** 按用户在对话里说的更新（shared/bug/chat.ts）：可以顶掉还在等确认的上一份 */
  fromChat = false,
): ReportCheck {
  const prev = list.at(-1)
  const phase = inputPhase(input, c, list)
  const stop =
    prev?.status === 'pending' && !fromChat
      ? prev.awaiting
        ? `第 ${revOf(prev)} 版的日志已经加好、在等用户复现贴日志，不要再交：结束这一轮，等用户的日志。`
        : `第 ${revOf(prev)} 版还在等用户确认，不要重复交：结束这一轮，等确认结果交回给你。`
      : flowStop(phase, c, list)
  if (stop) return { phase, stop, lack: [], answers: '' }
  const lack = [
    // 调用栈树的结构和编号（stack-check.ts）：根因、方案这一版必须有入口和出错点，只写 location 不算
    ...lackOf(stackProblem(c, phase), !c.stack.length, 'stack（调用栈树：入口到出错点）'),
    // 功能结构（时序图、类图、架构页，views.ts）：图的种类、节点名、默认页签有没有内容
    ...lackOf(viewsProblem(c)),
    ...(phase === 'cause'
      ? causeLack(c)
      : phase === 'plan'
        ? planLack(c, list)
        : lackOf(
            phase === 'evidence'
              ? evidenceLack(c, input, list)
              : phase === 'fix'
                ? fixLack(c)
                : verifyLack(c, input, list),
          )),
  ]
  return { phase, stop: '', lack, answers: unanswered(prev, answers) }
}

/** 一次退回里有几处问题：编号列出来，让 Agent 一次改完 */
export const joinProblems = (xs: string[]) =>
  xs.length === 1
    ? xs[0]
    : `这一版有 ${xs.length} 处要改，一次改完再交：\n${xs.map((x, i) => `${i + 1}. ${x}`).join('\n')}`

/** 不进档案、只写在 submit_diagnosis 里的几项：退回后要照原样再带一次 */
const SUBMIT_ONLY = ['whatChanged', 'fromChat', 'answers']

/**
 * 退回末尾写明下一步调哪个工具：缺的是档案字段就先用 update_bug_case 一次记全再交；只差回应用户的意见就直接再交。
 * 这次直接带来的档案字段退回前已经记进档案了（submitOnce），所以没点到名的都不用重写
 */
export function nextCall(phase: BugPhase, c: BugCase, inCase: boolean, input: Record<string, unknown>): string {
  const again = SUBMIT_ONLY.filter((k) => input[k] !== undefined)
  const unproven = !c.confirmed && (phase === 'cause' || phase === 'plan') ? '；根因真没证实就改交 "evidence"' : ''
  const submit = `submit_diagnosis（phase: "${phase}"${again.length ? `，${again.join('、')} 照样带上` : ''}${unproven}）`
  return inCase
    ? `下一步：先调一次 update_bug_case，把上面点到的字段一起记上（没点到的档案里都有，不用重写），再调 ${submit}。`
    : `下一步：直接再调 ${submit}，档案里的字段不用重写。`
}

/** 草稿离下一版还差什么（update_bug_case 的返回）：按推出来的阶段查，一次说全，免得交上去才被退回 */
export function draftLeft(c: BugCase, list: Diagnosis[]): string {
  const base = list.at(-1)?.status === 'pending' ? list.slice(0, -1) : list
  const { phase, stop, lack, answers } = checkReport(c, base)
  const at = `「${PHASE_TEXT[phase]}」`
  if (stop) return `按现在的档案下一版是${at}：${stop}`
  if (lack.length)
    return `按现在的档案下一版是${at}，交之前还要补：${lack.map((x) => x.brief.replace(/。$/, '')).join('；')}。`
  return `下一版${at}需要的都齐了：查清了就调 submit_diagnosis（phase: "${phase}"${answers ? '，answers 逐条回应用户的意见' : ''}），档案字段不用再写。`
}
