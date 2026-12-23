import { setChild } from '../../../shared/children/task-child.ts'
import { bugOf } from '../../../shared/bug/task-bug.ts'
import { bugRecordDraft } from '../../../shared/bug/diagnosis.ts'
import { fixBriefMd, fixBriefOf, fixBriefPrompt } from '../../../shared/bug/fix-brief.ts'
import { clipWithFile } from '../inbox-file.ts'
import { randomUUID } from 'node:crypto'
import { branchCommits, gitNumstat } from '../../exec/git.ts'
import { type HandoffInput, handoffText } from '../../../shared/handoff.ts'
import { overrideText, triageText, type ReviewOverride, type TriageItem } from '../../../shared/review/gate.ts'
import { placedFiles } from '../../attachments.ts'
import { commitWorktree } from '../../exec/worktree.ts'
import { markChildWrapUp } from '../../../shared/plan/index.ts'
import { shrinkClaims } from '../../claims.ts'
import { isolated } from '../helpers.ts'
import type { MergeCtx } from './context.ts'
import { checkWrapUp } from './checks.ts'
import { owedText } from '../../../shared/children/wrap-owed.ts'
import { buildSkip } from './build.ts'
import { catchUpChanges, wrapMark } from './fresh-changes.ts'
import { recheckWrapUp, wakeTask } from './wake.ts'
import { wrapRequestLetter } from '../../../shared/prompt/letters/wrap.ts'

/**
 * 子对话只剩合回时请父对话收尾（ADR 0005）：子对话这边能做的都做完了——计划除了合回都做完、
 * 后台命令都结束、没有等用户 / 父对话回答的提问、编译测试在自己的分支里跑通（tests 写明）。
 * 面板先把现在的改动提交到它的分支，记下收尾请求，计划最后一步标「等待中」，再把请求交给父对话马上处理；
 * 合并、改计划、删分支都由父对话调用 finish_child 发起（面板做 git 操作，父对话决定什么时候收）。
 * 合并就是验收：所以测试必须在这之前、在子对话自己的分支里做完
 */
export async function submitMerge(
  ctx: MergeCtx,
  childId: string,
  note: string,
  tests: string,
  /** UE 项目：合回去后父对话要接着编译（独立分支里编不了 UE，见 ADR 0004） */
  build = false,
  /** 交接要点（见 ADR 0007）：以后再被叫醒、上下文又大时只带这份摘要 */
  handoff: HandoffInput = {},
  /** 对最近一次评审每条高级、中级意见的处置（见 ADR 0009）：门禁按它放行，原样交给父对话验收 */
  triage: TriageItem[] = [],
  /**
   * 显式放行（见 shared/review/gate.ts）：评审没过而用户明确要求「已知问题也合并」时带上。
   * 只有门禁真的拦下时它才生效；生效后记录会写在任务上、并随收尾消息交给父对话
   */
  override?: ReviewOverride,
): Promise<{ ok: boolean; info: string }> {
  const { sc, mergeNudged } = ctx
  const entry = sc.live.get(childId)
  const tk = entry?.task ?? (await sc.store.get(childId))
  if (!tk?.parentTaskId) return { ok: false, info: '只有子对话能请父对话收尾' }
  // 共用父对话目录的子对话（P4、没有版本管理、项目设成共用目录）：没有分支要合，但下面的校验一条不少，
  // 评审、测试、交接、父对话验收是交付的必备步骤，不跟着版本管理方式变（用户 2026-10-31 定的）。查什么在 checks.ts
  const own = isolated(tk)
  // 只在它自己这一轮里补：不在跑时工作区里新冒出来的改动分不清是谁的
  if (entry) {
    const unread = await catchUpChanges(tk, await sc.taskDir(tk))
    if (unread) return { ok: false, info: unread }
  }
  const checked = await checkWrapUp(ctx, tk, own, { tests, build, handoff, triage, override })
  if ('stop' in checked) return { ok: false, info: checked.stop }
  // 父对话收下以后又改了：上次验收不再作数，退回的、收下请求的都一样。不清掉的话这一轮一结束又凭它标完成（turn-end.ts）：
  // 刚退回的没人再看，刚请了收尾的不等父对话再收一次
  const again = !!checked.edited && !!tk.child?.accepted
  if (again) setChild(tk, { accepted: undefined })
  if (checked.owed.length) {
    const r = owedText(checked.owed, ctx.wrapTold.get(childId))
    ctx.wrapTold.set(childId, r.told)
    if (checked.planMoved || again) {
      tk.updatedAt = new Date().toISOString()
      if (entry) entry.rev++
      await sc.store.update(tk.id, tk)
    }
    return { ok: false, info: r.info }
  }
  ctx.wrapTold.delete(childId)
  // 放行记录的时间由面板记：调用方自报的时间挡不住「先传一个过去的时间」
  const bypass = checked.bypass && { ...checked.bypass, at: new Date().toISOString() }
  const parentId = tk.parentTaskId
  const wt = own ? tk.worktree! : undefined
  // 先把现在的改动提交到它自己的分支：之后再改的不在这次合并里
  if (wt)
    try {
      await commitWorktree(wt, `Agent 面板：${tk.title}${note ? ` — ${note.slice(0, 60)}` : ''}`)
    } catch (e) {
      return { ok: false, info: `提交到独立分支失败：${(e as Error).message}` }
    }
  mergeNudged.delete(childId)
  const at = new Date().toISOString()
  // 面板补的事实（提交、改动文件）现在就读：合回去以后分支和目录会被删掉；共用目录的用这个对话记下的改动
  const [commits, changed] = wt
    ? await Promise.all([
        branchCommits(wt.path, tk.baseRef).catch(() => []),
        gitNumstat(wt.path, tk.baseRef, placedFiles(tk)).catch(() => null),
      ])
    : [[], Object.fromEntries(tk.changes.map((c) => [c.path, `+${c.add} -${c.del}`]))]
  const request = tk.messages.find((m) => m.role === 'user' && !m.step && !m.panel)?.text ?? ''
  const handoffRec = {
    text: handoffText(handoff, {
      title: tk.title,
      request,
      note,
      tests,
      branch: wt?.branch ?? '',
      base: wt?.baseBranch ?? '',
      commits,
      changed: changed ?? {},
      triage: triageText(triage),
      override: bypass ? overrideText(bypass) : '',
      shared: !wt,
    }),
    files: handoff.files ?? '',
    at,
  }
  setChild(tk, { handoff: handoffRec })
  // 改了什么才编译什么：只改 Lua、配置、表格、资源、文档时合回后不申请 UE 编译（Lua 用 luac -p 查语法就够）
  const files = [...new Set([...Object.keys(changed ?? {}), ...tk.changes.map((c) => c.path)])]
  const noBuild = build ? await buildSkip(sc, tk, files) : ''
  if (noBuild) build = false
  const mark = wt ? undefined : await wrapMark(tk, await sc.taskDir(tk))
  setChild(tk, {
    wrapRequest: { state: 'requested', at, note, tests, ...(build && { build }), info: '', ...(mark && { mark }) },
  })
  // 简版报告：不用用户确认，在子对话里记一行能展开回看（再次收尾时换成最新的）
  if (tk.bug?.kind === 'fix') {
    const brief = (bugOf(tk).fixBrief = fixBriefOf(handoff, note, tests, files, at))
    tk.messages.push({
      id: randomUUID(),
      role: 'system',
      agentId: '',
      step: '',
      text: fixBriefMd(brief),
      tools: [],
      panel: 'note',
      at,
    })
  }
  // 校验都过了才记放行；这次没绕过门禁就清掉旧的，留着的只能是当前这次收尾的放行
  tk.reviewOverride = bypass
  markChildWrapUp(tk, 'waiting', wt ? '已请父对话收尾，等父对话合并' : '已请父对话验收，等父对话收下')
  tk.updatedAt = at
  if (entry) entry.rev++
  await sc.store.update(tk.id, tk)
  // 共用目录：交了就不再改，声明了没碰的让出来；改过的留到父对话验收（completeChild 释放）
  if (!wt) shrinkClaims(sc.claims, tk)
  // 这次请求本身就是一次状态上报：一轮结束时不再报一遍「待收尾」
  sc.reportedState.set(childId, sc.reportKey(tk, 'wrapup'))
  const child = { id: tk.id, title: tk.title, state: 'wrapup' as const }
  // 用户报的 Bug（ADR 0046）：Bug 记录的草稿跟着收尾请求交给父对话
  const record = bugRecordDraft(tk)
  const delivered = await wakeTask(
    sc,
    parentId,
    tk,
    wrapRequestLetter({
      title: tk.title,
      id: tk.id,
      worktree: wt,
      tests: clipWithFile(parentId, `「${tk.title}」的验证`, tests, 600),
      noBuild,
      note: note ? clipWithFile(parentId, `「${tk.title}」的说明`, note, 300) : undefined,
      triage: triage.length ? clipWithFile(parentId, `「${tk.title}」的评审处置`, triageText(triage), 1500) : undefined,
      fixBrief: tk.bug?.fixBrief
        ? clipWithFile(parentId, `「${tk.title}」的修复简报`, fixBriefPrompt(tk.bug?.fixBrief), 1500)
        : undefined,
      record: record ? clipWithFile(parentId, `「${tk.title}」的 Bug 记录草稿`, record, 1500) : undefined,
      bypass: bypass ? overrideText(bypass) : undefined,
    }),
    {
      panel: 'wrapup',
      child,
      peer: await sc.peerOf(tk, 'child', 'wrapup', note || (wt ? '只剩合回，请收尾' : '只剩验收，请收尾')),
    },
  )
  // 没能马上交给父对话（退回了收件箱）：父对话空着就没人开新的一轮，过一会儿按「有子对话在等收尾」推它一次
  if (!delivered) setTimeout(() => void recheckWrapUp(sc, parentId), ctx.wrapRecheckMs).unref?.()
  return {
    ok: true,
    info: wt
      ? `已请父对话收尾：它会把你的分支合回原分支、标完成并删除独立分支，结果推回给你。${noBuild ? `合回后不申请编译：${noBuild}` : ''}现在结束这一轮，不要再改文件（这次提交之后再改的不在这次合并里）；父对话退回要你补的，按它说的做完再调用 submit_merge。`
      : '已请父对话验收：它核对后标完成，结果推回给你。现在结束这一轮，不要再改文件；父对话退回要你补的，按它说的做完再调用 submit_merge。',
  }
}
