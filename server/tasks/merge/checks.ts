import { designGate } from '../../../shared/design-child/index.ts'
import { editedSince } from '../../../shared/review/edited-since.ts'
import { tempLeftovers } from './temp-leftovers.ts'
import { diagnosisOwed } from '../../../shared/bug/diagnosis.ts'
import { fixBriefMissing } from '../../../shared/bug/fix-brief.ts'
import { projectChanges } from '../../exec/file-events.ts'
import { generatedFile, sinceReview } from '../../exec/review-since.ts'
import { ownFiles } from '../../own-changes.ts'
import { editedAfterAccept } from './fresh-changes.ts'
import { type HandoffInput, handoffMissing, handoffTemplate } from '../../../shared/handoff.ts'
import {
  reviewGate,
  type ReviewOverride,
  type ReviewOverrideNote,
  type TriageItem,
} from '../../../shared/review/gate.ts'
import { reviewerCheck } from '../../../shared/review/reviewer.ts'
import { type AfterReview, fileNames, lastReviewed, unreviewed } from '../../../shared/review/since.ts'
import { buildGate } from '../../../shared/build-ask.ts'
import type { WrapOwed } from '../../../shared/children/wrap-owed.ts'
import { activePlan, openWork } from '../../../shared/plan/index.ts'
import { reopenReviewStep, settleReviewSteps } from '../../../shared/plan/review.ts'
import type { Task } from '../../../shared/schema.ts'
import { helperRunning } from '../../../shared/tasks/helpers.ts'
import { awaitedJob } from '../../background.ts'
import { gateDeny, gateReleased } from '../../hooks/overrides.ts'
import { REVIEW_GATE } from '../../../shared/hooks/override.ts'
import { t } from '../../../shared/i18n.ts'
import { childReviewOn } from '../children/review-policy.ts'
import type { MergeCtx } from './context.ts'
import type { TasksScope } from '../scope.ts'
import { buildSigOf } from './build.ts'

/** submit_merge 带来的、要核对的那几样 */
export interface WrapInput {
  tests: string
  /** UE 项目：合回去后父对话要接着编译 */
  build: boolean
  handoff: HandoffInput
  triage: TriageItem[]
  override?: ReviewOverride
}

type Bypass = Omit<ReviewOverrideNote, 'at'>

/**
 * stop：现在谁也收不了（父对话正在合并、在跑测试），和差什么无关；owed 空的就是都齐了。
 * planMoved：计划里的评审步骤跟着门禁变了（退回进行中），没收成也要存盘
 * edited：父对话收下以后又改了文件，上次验收不再作数，要它再收一次
 */
export type WrapCheck = { stop: string } | { owed: WrapOwed[]; bypass?: Bypass; planMoved?: boolean; edited?: boolean }

/** 评审这一项的结论：差什么、放行记录；没再改过文件（covered）、又改了哪些（changed）时计划里的评审步骤要跟着变 */
interface ReviewCheck {
  owed?: WrapOwed
  bypass?: Bypass
  /** 上次评审（或验收）之后没再改过文件：计划里还开着的评审步骤不用再做，值是写进那一步备注的说明 */
  covered?: string
  /** 评审之后又改了、还没看过：值是写进计划里评审步骤备注的说明 */
  changed?: string
}

/**
 * 子对话能不能请父对话收尾：把能查的一次查完，按「先做哪个」排（报告 B4，2026-12-23）。
 * 以前查到一项就返回，缺三样就要白跑三次；现在只有查不了的才留到下一次，并在那一件里写明后面还要查什么（then）。
 * 顺序就是做事的顺序：Bug 流程和方案定稿 → 等回答的提问 → 计划剩下的步骤 → 临时代码 → 后台命令 →
 * 评审 → UE 编译 → 测试说明 → 交接摘要（最后写，前面还有事时不贴模板，免得它先写了、改完代码又得重写）
 */
export async function checkWrapUp(ctx: MergeCtx, tk: Task, own: boolean, input: WrapInput): Promise<WrapCheck> {
  const { sc, merging } = ctx
  // 合回已完成、父对话在跑范围为 parent 的步骤（ADR 0018 / 0020）：等它跑完，不能重复请求
  if (sc.parentTesting(tk.id, tk))
    return {
      stop: '没有请求收尾：你的分支已经合回，父对话正在跑范围为「全量，合并后由父对话跑」的步骤。结果推回来时：通过就自动标完成、删分支；失败按报错修好再调用 submit_merge。',
    }
  // 只认内存里的 merging：记录上的 merging 可能是合并途中面板重启、或旧版本没清掉留下的
  if (merging.has(tk.id)) return { stop: '父对话正在合并你的分支，等结果推回来。' }

  // 面板临时目录里的文件不算项目改动（以前被钩子拦下的写入也记进了改动清单，见 exec/file-events.ts）
  const dir = await sc.taskDir(tk)
  const files = projectChanges(tk.changes, dir).map((c) => c.path)
  const edited = await editedAgain(tk, dir)
  const review = await reviewCheck(ctx, tk, own, input, edited)
  const owed: WrapOwed[] = []
  const need = (text: string | false | undefined, more?: Omit<WrapOwed, 'text'>) => {
    if (text) owed.push({ text, ...more })
  }

  // 父对话派来的 Bug（ADR 0045）：要有用户确认过的方案，实际改动不超出方案里的文件
  for (const x of diagnosisOwed(tk, files)) need(x)
  // 方案子对话（ADR 0095）：文档定稿确认了才收，写的文件不超出定稿
  need(designGate(tk, files))
  if (tk.requests.length || tk.child?.parentAsks?.length)
    need('还有等用户或父对话回答的提问。等回答回来、按回答处理完。')
  // 评审那一步没标完成的由评审门禁说（连着怎么派评审），这里不重复列；上次评审还算数的，收下时由面板标完成
  const left = openWork(tk).filter((x) => !((review.owed || review.covered) && x.review))
  if (left.length)
    need(
      `计划还有步骤没做完（${left
        .slice(0, 5)
        .map((x) => `${x.id}「${x.title}」`)
        .join('、')}）。做完并用 set_plan 标完成；确实不做的从计划里删掉并说明原因。`,
    )
  // [排查-…] 临时代码清掉才收尾（文档里提到这个前缀的不算）：以前只管用户报的 Bug（ADR 0046），
  // 碰杯测试复盘 A7：普通对话里查问题加的调用栈日志一样进了改动列表，收尾没人提醒、合回去才发现
  const temp = await tempLeftovers(dir, files)
  if (temp.length)
    need(`还有 [排查-…] 临时代码没删：\n${temp.join('\n')}\n删掉（确实要留的按项目的日志规范改写、去掉前缀）再收尾。`)
  // 后台还在跑的命令多半就是测试：没跑完就不算跑通，合进去后回收分支还会把它掐掉
  const jobs = sc.background.list(tk.id).filter(awaitedJob)
  if (jobs.length)
    need(`后台还有命令没跑完（${jobs.map((j) => `「${j.name}」`).join('、')}）。等结果推回来、确认通过。`)
  if (review.owed) owed.push(review.owed)
  // 共用目录的 UE 子对话（ADR 0004）：改了要编译的文件，就要有这次改动的编译通过结果才能请父对话验收。
  // 面板侧的硬约束：提示词里说了「编译通过再 submit_merge」，模型照样会申请完编译就顺手交收尾，
  // 交了之后父子两边都以为对方会动，子对话一直停在「待收尾」（用户 2026-11-04 报）
  if (input.build && !own) need(buildGate(tk.child?.buildAsk, await buildSigOf(sc, tk)))
  // 合并就是验收：没写跑了什么就不收，免得没验证的改动进了父对话的分支
  if (!input.tests)
    need(
      'tests 里写上你在独立分支里跑了哪些编译、测试和结果。没跑通就先修好再调用；这次确实不需要测试（只改了文档、注释）时写明原因。',
    )
  const missing = handoffMissing(input.handoff)
  if (missing.length)
    need(
      `handoff 里还缺「${missing.join('、')}」${owed.length ? '：前面几件做完再写' : ''}。以后父对话再把消息交给你、上下文又大时，新会话只带这份交接摘要。`,
      owed.length ? undefined : { how: `按这个模板写（每项写具体路径和结论，不写过程）：\n${handoffTemplate()}` },
    )
  // 直接修的用户 Bug（kind: "fix"，分析稿 B2）：要写根因一句，面板出简版报告
  need(fixBriefMissing(tk, input.handoff))

  if (owed.length)
    // 评审完又改了：页面上评审那一步跟着退回进行中，不能门禁说还差、计划里却是完成
    return { owed, planMoved: !!review.changed && reopenReviewStep(tk, review.changed), edited }
  if (review.covered) settleReviewSteps(tk, review.covered)
  // 用户的放行只能用一次：别的都齐了、真的要靠它过门禁时才用掉，不然差一份摘要就得请用户再点一次
  if (review.bypass?.by === 'user') gateDeny(tk, REVIEW_GATE, t('评审门禁'), '', review.bypass.blocked)
  return { owed, bypass: review.bypass, edited }
}

/** 父对话收下过，那以后又改了文件（没收下过的不算） */
const editedAgain = async (tk: Task, dir: string) =>
  !!tk.mergedAt && (editedSince(tk.messages, tk.mergedAt) || (await editedAfterAccept(tk, dir, tk.mergedAt)))

/**
 * 合回前必须先评审：收尾流程是 改完 → 快速检查 → 评审（计划里的独立步骤） → 按意见改 → 完整测试 → submit_merge，
 * 评审就是一次普通的 spawn_agents，结论从它用 submit_verdict 交的里读（见 shared/review/gate.ts）。
 * 要不要再评看上次评审之后改没改过文件，不看计划换没换（报告 B5）
 */
async function reviewCheck(
  ctx: MergeCtx,
  tk: Task,
  own: boolean,
  input: WrapInput,
  edited: boolean,
): Promise<ReviewCheck> {
  const { sc } = ctx
  // 改过文件才要评审：独立分支是 begin_edit 要改文件时才开的，开了就算交付代码；
  // 共用目录看这个对话记下的改动（Git 按差异算，P4 和没有版本管理时按 CLI 报的写文件）。只读排查不用评审。
  // 评过一次的接着往下看：清单里没有命令行改的，只用 sed、脚本改代码的对话，评审之后又改了也要看得出来
  const idle = !own && !tk.changes.length
  if (idle && !tk.steps.some((s) => s.snapshot)) return {}
  // 合回过一次、之后没再改文件：上次的验收已经覆盖这些改动，不要求为没改代码的一轮再评审（A5）
  if (tk.mergedAt && !edited) return { covered: '上次验收之后没再改过文件，不用再评审' }
  // 方案子对话只写用户逐字确认过的文档定稿：定稿本身就是用户审过的，不再要评审步骤（ADR 0095）
  if (tk.child?.design) return {}
  // 全能对话的子对话（shared/parent-modes 的 childReview 是 onRequest）：评审只在用户要时才做，收尾不过评审门禁
  if (!(await childReviewOn(sc, tk))) return {}
  // 读不到角色列表时单独说明：兜底成空数组会让门禁报「还没有真的派过评审」，把模型引向重复派评审
  const known = await sc.deps.agents.list().catch(() => null)
  if (!known) return { owed: { text: '读取角色列表失败，查不了评审：稍后再试一次。' } }
  const isReviewer = reviewerCheck(known)
  const after = await afterReview(sc, tk, isReviewer)
  // 清单是空的、又没再动过：和从没改过文件一样，不看评审。接不上那次评审时看它有没有改过（每轮的记录里列着命令改的）
  const moved = async () =>
    !!after && ('error' in after || !!after.files.length || (!!after.lost && !!ownFiles(tk, await sc.taskDir(tk)).size))
  if (idle && !(await moved())) return {}
  if (after && 'error' in after)
    return { owed: { text: `读不出上次评审之后改了哪些文件（${after.error}）：稍后再试一次。` } }
  const gate = (o?: ReviewOverride) =>
    reviewGate(tk.steps, isReviewer, activePlan(tk)?.steps ?? [], input.triage, o, after)
  const plain = gate()
  if (plain.ok)
    return after
      ? {
          covered: after.files.length
            ? '评审之后只有写明了不用再评的小改（注释、文档、配置值），没有再派评审'
            : '上次评审之后没再改过文件，不用再评',
        }
      : {}
  const again = after ? unreviewed(after.files, input.triage) : []
  // 复看正在跑：计划里不再标「要接着看」，派出去时已经清过，这时写回来看完了也没人清
  const looking = tk.steps.some((s) => helperRunning(s) && isReviewer(s.agentId))
  const what = after?.lost
    ? `说不清评审之后又改了什么（${after.lost}），要整份再看一次`
    : again.length && `评审之后又改了 ${fileNames(again, 5)}，要接着上次评审看这部分`
  const changed = (!looking && what) || undefined
  const { override } = input
  // 以用户的名义放行（by: user）只认用户在 request_override 卡片上点的（ADR 0070）：以前是执行角色自报
  if (override?.by === 'user' && !gateReleased(tk, REVIEW_GATE)) {
    // 记下拦了什么：request_override 的卡片按这份记录写，不信 Agent 自报
    gateDeny(tk, REVIEW_GATE, t('评审门禁'), '', plain.text)
    return {
      owed: {
        ...plain,
        text: `${plain.text}review_override 写了 by: "user"，但用户还没在卡片上放行：先调用面板工具 request_override（gate 填 "${REVIEW_GATE}"）请用户确认，同意后再调用 submit_merge。`,
      },
      changed,
    }
  }
  const r = override ? gate(override) : plain
  return r.ok ? { bypass: r.bypass } : { owed: r, changed }
}

/** 上次评审之后又改了什么；没评过、git 项目的旧记录没有快照时不给，门禁照原来的规则看 */
async function afterReview(
  sc: TasksScope,
  tk: Task,
  isReviewer: (id: string) => boolean,
): Promise<AfterReview | { error: string } | undefined> {
  const base = lastReviewed(tk.steps, isReviewer)
  if (!base) return undefined
  try {
    const r = await sinceReview(await sc.taskDir(tk), tk, base)
    if (!r) return undefined
    return {
      base,
      files: 'files' in r ? r.files.filter((f) => !generatedFile(f.path)) : [],
      ...('lost' in r && { lost: r.lost }),
      planned: !!tk.plans?.some((p) => p.steps.some((s) => s.review)),
    }
  } catch (e) {
    return { error: (e as Error).message }
  }
}
