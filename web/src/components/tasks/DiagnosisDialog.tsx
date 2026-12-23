import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { FileSearch } from 'lucide-react'
import type { Attachment, Task, TaskRequest } from '@shared/schema'
import { attachChip } from '@shared/composer'
import type { Diagnosis } from '@shared/bug/diagnosis-schema'
import { diagnosisMarkdown, diagnosisView } from '@shared/bug/diagnosis-md'
import { causeInPlan, labelOf, phaseOf } from '@shared/bug/phase'
import { autoOn } from '@shared/bug/auto'
import { mergesVerify, recheckVerdict } from '@shared/bug/recheck'
import { Checkbox } from '@/components/ui/checkbox'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'
import { readBase64 } from '@/components/chat/Attachments'
import { ReviewDialog, type NoteKind, type ReviewRaw } from './ReviewDialog'
import { DiagnosisStages } from './DiagnosisStages'
import { DiagnosisCard, ReportFold } from './DiagnosisCard'
import { CleanupStatus, useCancelCleanup } from './DiagnosisCleanup'
import { LogWatch, PatchReminder, usePatch, WorkspacePatch } from './DiagnosisEvidence'
import { patchKindOf } from '@shared/bug/patch'
import { probedReady } from '@shared/bug/probe'
import { Button } from '@/components/ui/button'
import { PROBE_ICON, ProbeForm } from './ProbeForm'
import { ProbeCancelNote, ProbeLedger, ProbeRecords } from './ProbeLedger'
import { compareBase, DiagnosisCompare, RedoBadge } from './DiagnosisCompare'
import { ChatBasis, ChatStale } from './DiagnosisChat'
import { UncheckedNotice } from './DiagnosisUnchecked'

/**
 * Bug 的诊断报告（ADR 0045）：父对话派来的 Bug，子对话每到一个关口交一版（论证、根因、修复方案、验证），
 * 用户在这里同意、标出疑问、贴日志或取消。
 * 审阅弹窗和工作流节点的确认是同一个（ReviewDialog），多了标注种类、多版切换；
 * 决定交给服务端记下，再把返回的话作为一条消息发给子对话（发消息那条路负责叫醒它）
 */

const KINDS: () => NoteKind[] = () => [
  { id: 'question', label: t('疑问'), placeholder: t('哪里看不明白、觉得不对，要它查清楚') },
  { id: 'change', label: t('改方案'), placeholder: t('方案要怎么改：换修法、缩小或扩大范围') },
  { id: 'info', label: t('补充信息'), placeholder: t('你知道的事实，例如什么时候开始坏的') },
]

/** 贴在框里的日志超过这么多字就存成附件（服务端交给 AI 的文字也按这个上限） */
const MAX_PASTE = 20000

const STATUS: Record<Diagnosis['status'], () => string> = {
  pending: () => t('等你确认'),
  questioned: () => t('你提了意见，它在接着分析'),
  approved: () => t('你已同意'),
  answered: () => t('你给了日志，它在分析'),
  superseded: () => t('已被后面交的报告取代'),
  cancelled: () => t('你取消了，这次不修'),
}

/** 一版的状态：验证阶段的「给了结果」「点了结束」和别的阶段说法不同 */
const statusOf = (d: Diagnosis) => {
  if (d.status === 'pending' && d.awaiting) return t('日志已加好，等你复现')
  if (d.status === 'cancelled' && d.cleanup?.state === 'running') return t('已取消，在删临时日志')
  if (d.status === 'cancelled' && d.cleanup?.state === 'failed') return t('已取消，日志没删干净')
  if (phaseOf(d) === 'verify' && d.status === 'answered') return t('你给了验证结果，它在分析')
  if (phaseOf(d) === 'verify' && d.status === 'approved') return t('你结束了验证')
  // 面板按「没有要注意的就自动通过」替你同意的（分析稿 B2）：和你亲手点的分开写
  if (d.status === 'approved' && d.auto) return t('面板自动通过（没有要注意的）')
  // 你在对话里让它照这个做，它按对话更新了报告（shared/bug/chat.ts）：和你在报告上点的分开写
  if (d.status === 'approved' && d.approvedBy?.kind === 'chat') return t('你在对话里确认了')
  return STATUS[d.status]()
}

/** 关键代码的那几行：codeRef 写的是位置，代码从对话的工作区读（不让 Agent 抄，抄的会和实际对不上） */
// 有 codeRefs 的新报告用交报告时取的快照（shared/bug/quotes.ts），不再现读
const refKey = (d: Diagnosis) =>
  d.codeRef?.file && !d.codeRefs?.length ? `${d.codeRef.file}:${d.codeRef.start}-${d.codeRef.end}` : ''

/** 最多显示这么多行：Agent 写的范围太大时只取开头，出错行在范围外就不标 */
const MAX_LINES = 30

function useSnippets(taskId: string, list: Diagnosis[], open: boolean) {
  const [map, setMap] = useState<Record<string, string>>({})
  const want = useMemo(() => [...new Set(list.map(refKey).filter(Boolean))], [list])
  useEffect(() => {
    if (!open) return
    let off = false
    for (const d of list) {
      const key = refKey(d)
      const r = d.codeRef
      if (!key || !r || key in map || !want.includes(key)) continue
      api
        .taskFile(taskId, r.file)
        .then((f) => {
          if (off || !f.exists || f.binary) return
          const lines = f.content.split(/\r?\n/).slice(r.start - 1, Math.min(r.end, r.start - 1 + MAX_LINES))
          if (lines.length) setMap((m) => ({ ...m, [key]: lines.join('\n') }))
        })
        // 读不到（文件删了、导入的对话没有目录）就只写出错位置，不打扰
        .catch(() => {})
    }
    return () => {
      off = true
    }
    // 只在打开、要读的位置变了时读；map 是结果，放进依赖会读完又触发一遍
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, want, open])
  return map
}

/**
 * 每一份报告的标题、正文和状态：决策卡、这一步要审的、收起的依据和背景（用户 2026-11-07 确认的设计稿）；
 * author：引入点写不写作者（设置里的开关）。第几版只在结论被推翻时加（nextRev），同一版同一阶段交了几轮的标出第几轮
 */
function versionsOf(
  list: Diagnosis[],
  author: boolean,
  snippets: Record<string, string>,
  changed: string[] | undefined,
  teamNames: Set<string>,
  status?: (d: Diagnosis) => ReactNode,
  /** 决策卡下面的（临时排查改动清单，效果图 2） */
  below?: (d: Diagnosis) => ReactNode,
) {
  return list.map((d, i) => {
    // 第几版带小版本（按你的提问重出的是 N.1，用户 2026-11-13 定）；同一版号只有论证多轮时写第几轮
    const { ver: n, round: k } = labelOf(d, list)
    const phase = phaseLabel(d)
    const base = compareBase(d, list)
    const label = k > 1 ? t('第 {n} 版 · {phase} · 第 {k} 轮', { n, phase, k }) : t('第 {n} 版 · {phase}', { n, phase })
    return {
      key: String(d.version),
      // 按你在对话里说的更新的一版（用户 2026-11-13 定）：标出来，和按报告上的意见重出的分开
      label: d.chat?.length ? t('{label} · 按对话', { label }) : label,
      // 下拉按阶段分组（用户 2026-11-06 要求），组名已是阶段，列表里只写第几版、第几轮
      group: phase,
      short: k > 1 ? t('第 {n} 版 · 第 {k} 轮', { n, k }) : t('第 {n} 版', { n }),
      ...viewOf(
        d,
        list[i - 1],
        { author, list, snippet: snippets[refKey(d)], changed },
        teamNames,
        <>
          <RedoBadge d={d} list={list} />
          {status?.(d)}
        </>,
        below?.(d),
      ),
      compare: base && <DiagnosisCompare d={d} base={base} list={list} author={author} />,
      status: statusOf(d),
    }
  })
}

function viewOf(
  d: Diagnosis,
  prev: Diagnosis | undefined,
  opts: Parameters<typeof diagnosisView>[2],
  teamNames: Set<string>,
  /** 卡片上面的一条（取消修复后删临时日志的进度） */
  status?: ReactNode,
  below?: ReactNode,
) {
  const v = diagnosisView(d, prev, opts)
  return {
    detail: v.main,
    lead: (
      <>
        {status}
        <DiagnosisCard card={v.card} teamNames={teamNames} />
        {below}
      </>
    ),
    after: v.background ? <ReportFold text={v.background} teamNames={teamNames} /> : undefined,
  }
}

/** 根因页的「不认同」（用户 2026-11-13 定）：和「提问 / 补充」分开，交回去的意思是推翻 */
const REJECT_CAUSE = () => ({
  label: t('不认同，推翻重查'),
  hint: t('它认为证据不够会回到论证加日志（升一个大版本），否则逐条回答后再交'),
})

const phaseLabel = (d: Diagnosis) =>
  ({ evidence: t('论证'), cause: t('根因'), plan: t('修复方案'), fix: t('修复'), verify: t('验证') })[phaseOf(d)]

/**
 * 每个阶段的按钮和提示（用户 2026-11-05 定的流程）：
 * 论证同意加日志（手上有日志可以直接交），等你复现时交日志；根因同意或否决；方案确认开始修；验证交日志或直接结束
 */
/** 每一步的按钮和提示：reject 是「不认同」按钮（只有根因页有），intent 是「修改」按钮交回去的意图 */
interface PhaseCfg {
  texts: { approve: string; revise: string; hintApprove: string; hintRevise: string }
  supply?: { label: string; primary?: boolean; hint: string }
  noApprove?: boolean
  placeholder?: string
  reject?: { label: string; hint: string }
  intent?: 'ask' | 'reject'
}

function phaseTexts(d: Diagnosis, list: Diagnosis[]): PhaseCfg {
  const phase = phaseOf(d)
  // 快速级别根因和方案合成一版：点一次就同意根因并开始修
  if (causeInPlan(d, list))
    return {
      texts: {
        approve: t('同意根因并按这个修'),
        revise: t('提问 / 补充，出新一版'),
        hintApprove: t('根因和修复方案一起确认，确认了它才开始改代码；有疑问或要补充先选中文字标注'),
        hintRevise: t('把疑问和补充按编号交回：它逐条回应、重新评估后出新一版给你再看'),
      },
      reject: REJECT_CAUSE(),
    }
  if (phase === 'evidence' && d.awaiting)
    return {
      texts: {
        approve: '',
        revise: t('有疑问'),
        hintApprove: '',
        hintRevise: t('「有疑问」把标注交回，它先回答再接着论证'),
      },
      supply: {
        label: t('交日志，继续分析'),
        primary: true,
        hint: t('按报告里的步骤复现，把日志贴在右下角或引入日志文件、截图，它接着分析'),
      },
      noApprove: true,
      placeholder: t('把复现得到的日志贴在这里，也可以粘贴或拖进日志文件'),
    }
  if (phase === 'evidence')
    return {
      texts: {
        approve: t('同意加日志'),
        revise: t('提问 / 补充，出新一版'),
        hintApprove: t('同意后它只在日志计划里的文件加临时日志，不改逻辑；手上已有日志可以贴在右下角直接交'),
        hintRevise: t('把疑问和补充按编号交回：它逐条回应、重新评估后出新一版论证给你再看'),
      },
      supply: { label: t('我有日志，直接分析'), hint: t('不用它加日志：直接分析你贴的日志') },
      placeholder: t('整体意见（可选）；手上已有日志可以贴在这里，或粘贴、拖进日志文件'),
    }
  if (phase === 'cause')
    return {
      texts: {
        approve: t('同意根因'),
        revise: t('提问 / 补充，出新一版'),
        hintApprove: t('同意根因它就开始设计修复方案；有疑问或要补充就选中文字标注，觉得根因不对点「不认同」'),
        hintRevise: t(
          '不是否定根因：它逐条回应疑问、把补充当新证据重新评估，出新一版给你再看；觉得根因不对点「不认同」',
        ),
      },
      reject: REJECT_CAUSE(),
    }
  if (phase === 'plan')
    return {
      texts: {
        approve: t('确认方案，开始修'),
        revise: t('提问 / 补充，出新一版'),
        hintApprove: t('方案没问题就确认，它才会开始改代码；有疑问或要补充先选中文字标注'),
        hintRevise: t('把疑问、改方案和补充按编号交回：它逐条回应、改好后出新一版给你再看'),
      },
    }
  // 修复（用户 2026-11-10 定）：看改了哪些代码、为什么，确认了才验证；在代码上标疑问，它逐条判断，对的改、不对的用事实反驳
  // 面板复核过回归测试改前失败、改后通过（分析稿 B9）：确认修复就同时算验证通过，少一次确认（B2 第 ① 条）
  // 脚本自证闭环（ADR 0092）：测试脚本改前失败、改后通过，影响面都验了，同样合进这一次确认
  if (phase === 'fix' && mergesVerify(d, list))
    return {
      texts: {
        approve: t('确认修复，验证也算通过'),
        revise: t('有疑问，让它分析'),
        hintApprove:
          recheckVerdict(d.recheck) === 'pass'
            ? t('面板自己跑过回归测试：改前失败、改后通过。确认后它跑完影响面验证就收尾，不再单独请你验证')
            : t('它跑过测试脚本：改前失败、改后通过，影响面也都验了。确认后直接收尾，不再单独请你验证'),
        hintRevise: t('「有疑问」把标注交回：它逐条判断，你说得对就改代码，不对会用代码、测试结果说明理由，再交给你看'),
      },
    }
  if (phase === 'fix')
    return {
      texts: {
        approve: t('确认修复，开始验证'),
        revise: t('有疑问，让它分析'),
        hintApprove: t('看过改动的代码和原因没问题就确认，它才开始验证；对哪几行有疑问，选中代码标注'),
        hintRevise: t('「有疑问」把标注交回：它逐条判断，你说得对就改代码，不对会用代码、测试结果说明理由，再交给你看'),
      },
    }
  return {
    texts: {
      approve: t('结束，跳过验证'),
      revise: t('还有问题'),
      hintApprove: '',
      hintRevise: t('「还有问题」把标注交回：它会回到论证或重新出方案'),
    },
    // 验证页的「还有问题」就是验证没过：推翻这次修法
    intent: 'reject' as const,
    supply: {
      label: t('交日志，确认修好'),
      primary: true,
      hint: t('按报告里的步骤复现，把日志贴在右下角或引入文件、截图；不想验证就点「结束」，它删掉临时日志后收尾'),
    },
    placeholder: t('把验证时的日志贴在这里，也可以粘贴或拖进日志文件'),
  }
}

/** 审阅弹窗：最新一版在等你时能处理，否则只读（随时回看） */
export function DiagnosisDialog({
  task,
  open,
  onOpenChange,
  onDone,
  version,
  dock,
}: {
  task: Pick<Task, 'id' | 'title' | 'bug'> & Partial<Pick<Task, 'changes' | 'messages'>>
  /** 打开时先看哪一份（交报告的顺序号）；不传看最新那份 */
  version?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone?: (task: Task) => void
  /** 停靠到右栏（分析稿 U7，见 diagnosis-window.tsx）：只管放在哪，审阅本身不变 */
  dock?: ComponentProps<typeof ReviewDialog>['dock']
}) {
  const { settings, agents } = useData()
  const author = settings?.bugAuthor !== false
  const list = task.bug?.diagnoses ?? []
  const last = list.at(-1)
  const snippets = useSnippets(task.id, list, open)
  // 和 ReviewDialog 一样稳定下来：Markdown 按引用比较，变了会重新解析、冲掉标注的位置
  const teamNames = useMemo(() => new Set(agents.map((a) => a.name)), [agents])
  const changed = task.changes?.map((c) => c.path)
  // 修复、验证这两步代码已经改了：取消时可以选连修复一起撤掉
  const cleanup = useCancelCleanup(task.id, !!last && (phaseOf(last) === 'fix' || phaseOf(last) === 'verify'))
  // 排查补丁（分析稿 B1）：等你复现 / 验证时能把独立分支里的日志或修复放到你的工作区；打开时查一次状态
  const patchKind = patchKindOf(last, probedReady(task.bug))
  const patch = usePatch(task.id, open && !!last)
  // 补排查（设计稿第 1 节）：报告在哪一步都能点，报告不重出；报告关了（不修了）就不能再加
  const [probing, setProbing] = useState(false)
  const canProbe = task.bug?.kind === 'report' && !!last && last.status !== 'cancelled'
  // 「后面几步没有要注意的就自动通过」（分析稿 B2）：默认沿用你上一次同意时的选择
  const [autoNext, setAutoNext] = useState(() => autoOn(list))
  if (!last) return null
  // 面板自己取日志（分析稿 B3）：等你复现、等你验证时，报告里写了日志文件就出「开始复现 / 取日志」
  const watchWhere = patchKind ? (last.awaiting?.collect ?? last.collect)?.where : undefined
  const req: Pick<TaskRequest, 'id' | 'title' | 'detail'> = {
    // 等你复现是同一版回到等你：换一个 id，标注和输入从头开始
    id: `${task.id}:${last.version}${last.awaiting ? ':logs' : ''}`,
    title: t('诊断报告 · {title}', { title: task.title }),
    detail: diagnosisMarkdown(last, list.at(-2), { author, list }),
  }
  // 候选方案里没选的那几个：点一下加一条「改方案」意见，退回让它按这个方案改好再交（ADR 0046，档案不由界面直接改）
  const presets =
    phaseOf(last) === 'plan'
      ? last.options
          .filter((o) => o.id && o.id !== last.chosen?.id)
          .map((o) => ({
            label: t('改用方案 {id}', { id: o.id }),
            quote: t('方案 {id}：{title}', { id: o.id, title: o.title }),
            comment: t('改用这个方案'),
            kind: 'change',
          }))
      : []
  const cfg = phaseTexts(last, list)
  // 决定已经记下：把话（和附上的日志文件）交给子对话，叫醒它接着做（在跑、在等下一句、停着都由发消息那条路处理）
  const hand = async (message: string, files: Attachment[], fallback: Task) => {
    const next = await api.sendMessage(task.id, message, files).catch((e: Error) => {
      toast.error(t('你的决定已经记下，但没能交给子对话：{error}', { error: e.message }))
      return fallback
    })
    onDone?.(next)
  }
  const notesOf = (raw?: ReviewRaw) =>
    (raw?.notes ?? []).map((n) => ({
      quote: n.quote,
      comment: n.comment,
      kind: (n.kind || 'question') as 'question' | 'change' | 'info',
    }))
  return (
    <>
      <ProbeForm
        task={task}
        open={probing}
        onOpenChange={setProbing}
        onDone={onDone}
        canPatch={!!patch.status?.eligible}
      />
      <ReviewDialog
        req={req}
        open={open}
        onOpenChange={onOpenChange}
        kinds={KINDS()}
        versions={versionsOf(
          list,
          author,
          snippets,
          changed,
          teamNames,
          (d) => (
            <>
              <UncheckedNotice d={d} />
              {d === last && (
                <ChatStale
                  task={task}
                  onSync={async () => {
                    const r = await api.syncDiagnosis(task.id)
                    await hand(r.message, [], r.task)
                  }}
                />
              )}
              <ChatBasis
                d={d}
                list={list}
                onJump={() => onOpenChange(false)}
                onRetract={
                  d === last && d.status === 'approved' && d.approvedBy?.kind === 'chat'
                    ? async () => {
                        const r = await api.decideDiagnosis(task.id, d.version, {
                          approve: false,
                          retract: true,
                          notes: [],
                          overall: '',
                        })
                        await hand(r.message, [], r.task)
                      }
                    : undefined
                }
              />
              {d === last && <WorkspacePatch patch={patch} kind={patchKind} />}
              <CleanupStatus task={task} d={d} onDone={onDone} />
            </>
          ),
          (d) =>
            d === last && (
              <ProbeLedger
                task={task}
                onDone={onDone}
                patch={patch}
                onProbe={canProbe ? () => setProbing(true) : undefined}
              />
            ),
        )}
        overallTools={
          watchWhere
            ? (tools) => <LogWatch key={req.id} taskId={task.id} where={watchWhere} tools={tools} />
            : undefined
        }
        initialVersion={version ? String(version) : undefined}
        dock={dock}
        slots={{
          footer: canProbe && (
            <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setProbing(true)}>
              <PROBE_ICON className="h-3.5 w-3.5" />
              {t('补排查')}
            </Button>
          ),
          aside: <ProbeRecords task={task} />,
        }}
        presets={presets}
        readOnly={last.status !== 'pending'}
        // 阶段条按整份档案画走到哪一步，点走过的一步切到那一步的报告，正在看的那步描边
        top={(key, show) => <DiagnosisStages list={list} shown={key} onShow={show} />}
        texts={cfg.texts}
        noApprove={cfg.noApprove}
        attach
        overallPlaceholder={cfg.placeholder}
        supply={
          cfg.supply && {
            ...cfg.supply,
            onSupply: async (raw) => {
              // 贴的日志太长：存成一个文件交路径过去，提示词里只放短的，不截断用户给的内容
              const long = raw.overall.length > MAX_PASTE
              const files = long
                ? [
                    ...raw.files,
                    await api.upload({
                      name: 'pasted-log.txt',
                      mime: 'text/plain',
                      data: await readBase64(new Blob([raw.overall], { type: 'text/plain' })),
                    }),
                  ]
                : raw.files
              const r = await api.decideDiagnosis(task.id, last.version, {
                approve: false,
                supply: true,
                logs: long ? '' : raw.overall,
                // 图片不算日志文件：它的路径已经在整体意见的文字里
                logFiles: files.filter((f) => attachChip(f) !== 'image').map((f) => f.path),
                notes: notesOf(raw),
                overall: '',
              })
              await hand(r.message, files, r.task)
            },
          }
        }
        cancel={{
          label: t('取消修复'),
          title: t('取消这次修复？'),
          description: cleanup.description,
          // 补丁还在你的工作区里：提醒先还原（取消后分支不合回，留在工作区的日志、修复没人管）
          extra:
            patch.status?.applied || cleanup.extra || task.bug?.probes?.length ? (
              <div className="flex flex-col gap-3">
                <PatchReminder patch={patch} />
                <ProbeCancelNote task={task} />
                {cleanup.extra}
              </div>
            ) : undefined,
          onAsk: () => {
            cleanup.ask()
            patch.refresh()
          },
          confirm: t('不修了'),
          // 代码里有临时日志：服务端返回叫它删日志的话，交给子对话（删完面板核对干净才关闭报告，用户 2026-11-10 定）；
          // 没有日志就不发话：交报告那一轮已经结束了，计划由服务端收口，它停着等你的下一句
          onCancel: async (overall) => {
            const r = await api.decideDiagnosis(task.id, last.version, {
              approve: false,
              cancel: true,
              drop: cleanup.drop,
              revertFix: cleanup.revertFix,
              notes: [],
              overall,
            })
            // 它正在回复：取消先记下，这一轮说完由面板执行（不再报错让你等着再点）
            if (r.queued) toast.info(t('它正在回复，这一轮说完后取消'))
            if (r.message) await hand(r.message, [], r.task)
            else onDone?.(r.task)
          },
        }}
        approveExtra={
          // 验证那一步的「确认」是结束验证，等你复现的那一版没有确认：都不放
          last.status === 'pending' && !last.awaiting && phaseOf(last) !== 'verify' ? (
            <Checkbox
              checked={autoNext}
              onChange={setAutoNext}
              label={<span className="text-xs text-muted">{t('后面几步没有要注意的就自动通过')}</span>}
              tip={t(
                '之后交上来的根因、修复方案、修复，决策卡上没有「要注意」的由面板直接通过，报告随时能打开回看；有「要注意」的、要你复现验证的照常停下等你',
              )}
            />
          ) : undefined
        }
        reject={
          cfg.reject && {
            ...cfg.reject,
            onReject: async (raw) => {
              const r = await api.decideDiagnosis(task.id, last.version, {
                approve: false,
                intent: 'reject',
                notes: notesOf(raw),
                overall: raw.overall,
              })
              await hand(r.message, raw.files, r.task)
            },
          }
        }
        onAnswer={async (allow, _text, raw) => {
          const r = await api.decideDiagnosis(task.id, last.version, {
            approve: allow,
            notes: notesOf(raw),
            overall: raw?.overall ?? '',
            ...(allow ? { autoNext } : { intent: cfg.intent ?? 'ask' }),
          })
          await hand(r.message, raw?.files ?? [], r.task)
        }}
      />
    </>
  )
}

/**
 * 对话里的一行记录：你确认了第几版、对第几版提了意见。「查看报告」只放在交报告的那一行工具调用上（用户 2026-11-03 定的），
 * 这里不再放入口，免得同一份报告到处都是按钮
 */
export function BugReportLine({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-1.5 text-footnote text-subtle">
      <FileSearch className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">{text}</span>
    </div>
  )
}
