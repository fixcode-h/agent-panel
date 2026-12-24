// AI 问你的问题：显示在输入框的位置（换掉输入框），一次可以问好几个，全部回答完再一起交回去。
import { useUserName } from '@/lib/user-name'
// 每个问题的选项最后一项都是「自己输入」。任务对话（CLI 的提问）和 UI 设计（AI 问风格等）共用
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, Loader2, PencilLine, X } from 'lucide-react'
import { recommendedIndex } from '@shared/tasks/ask-layout'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Num, OptionRow, QuestionHead } from './QuestionParts'
import { keepQuestionDraft, questionDraft, type Answer } from './question-draft'

/** 问题里的 @名字 只是普通文字时不当成提及高亮 */
const NO_NAMES = new Set<string>()

export interface PanelQuestion {
  /** 很短的标签，多个问题时显示在页签上 */
  header?: string
  question: string
  options: { label: string; description?: string }[]
  /** 可以选多个 */
  multiSelect?: boolean
  /** 推荐第几个选项（从 0 数）；没有时认 label 末尾的「（推荐）」 */
  recommended?: number
}

const empty = (): Answer => ({ picked: [], text: '', own: false })
const done = (a: Answer) => a.picked.length > 0 || (a.own && !!a.text.trim())

/** 一个问题的回答写成一句话：选的选项和自己写的，用顿号连起来 */
const answerText = (q: PanelQuestion, a: Answer) =>
  [...a.picked.map((i) => q.options[i]?.label ?? ''), ...(a.own && a.text.trim() ? [a.text.trim()] : [])]
    .filter(Boolean)
    .join('、')

export function QuestionPanel({
  questions,
  onSubmit,
  onSkip,
  skipLabel,
  onClose,
  closeLabel,
  label,
  who,
  teamNames,
  extra,
  submitLabel,
  note,
  draftKey,
  className,
}: {
  questions: PanelQuestion[]
  /** 每个问题一个回答（按顺序）；返回 Promise 时提交中显示转圈 */
  onSubmit: (answers: string[], picked: number[][]) => unknown
  /** 不回答（让 AI 自己选）或改用输入框；不给就没有这个按钮 */
  onSkip?: () => unknown
  skipLabel?: string
  /** 右上角的关闭：这个问题不回答，终止当前对话；不给就没有这个按钮 */
  onClose?: () => unknown
  /** 关闭按钮的提示，默认「不回答，终止对话」 */
  closeLabel?: string
  /** 左上角的标题，默认「需要你回答」 */
  label?: string
  /** 谁在问：Agent 的名字 */
  who?: React.ReactNode
  /** 问题正文里的 @名字 高亮：有名册时穿进来 */
  teamNames?: Set<string>
  /** 左下角一个次要按钮（任务对话的「这需要我去操作」）；不给就没有 */
  extra?: { label: string; title?: string; onClick: () => unknown }
  /** 提交按钮的说法：交上去不只是回答时写清会做什么；不给是「提交回答」 */
  submitLabel?: string
  /** 按钮上面的一段说明（提交会发生什么、刚才为什么没交上去） */
  note?: string
  /** 会被重新挂载的地方给：没提交的选择按它留着，挂回来接着选（question-draft.ts） */
  draftKey?: string
  className?: string
}) {
  const user = useUserName()
  const n = questions.length
  // 上次没提交就被重新挂载的：接着选
  const [kept] = useState(() => (draftKey ? questionDraft(draftKey) : undefined))
  const [at, setAt] = useState(kept?.at ?? 0)
  const [answers, setAnswers] = useState<Answer[]>(() => kept?.answers ?? questions.map(empty))
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const own = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  // 换了一组问题（下一个请求）：从头开始
  const key = questions.map((q) => q.question).join('\n')
  const shown = useRef(kept ? key : '')
  useEffect(() => {
    // 接着选的不重置，也不抢焦点：用户可能正在输入框里打字
    if (shown.current === key) return
    shown.current = key
    setAt(0)
    setAnswers(questions.map(empty))
    box.current?.focus({ preventScroll: true })
    // 只在问题变了时重置
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    if (draftKey) keepQuestionDraft(draftKey, { at, answers })
  }, [draftKey, at, answers])
  const q = questions[Math.min(at, n - 1)]
  const a = answers[at] ?? empty()
  const last = at === n - 1
  const rec = q ? recommendedIndex(q) : -1
  const all = answers.every(done)
  if (!q) return null

  const set = (next: Answer) => setAnswers((list) => list.map((x, i) => (i === at ? next : x)))
  const submit = async () => {
    if (!all || busy) return
    setBusy(true)
    try {
      await onSubmit(
        questions.map((qq, i) => answerText(qq, answers[i])),
        answers.map((x) => x.picked),
      )
    } finally {
      setBusy(false)
    }
  }
  const next = () => {
    if (!done(a)) return
    if (last) void submit()
    else setAt(at + 1)
  }
  const pick = (i: number) => {
    if (q.multiSelect) {
      set({ ...a, picked: a.picked.includes(i) ? a.picked.filter((x) => x !== i) : [...a.picked, i] })
      return
    }
    set({ picked: [i], text: a.text, own: false })
    // 单选：选了就到下一题（最后一题等你点提交，可以再看一眼）
    if (!last) setTimeout(() => setAt((x) => Math.min(x + 1, n - 1)), 160)
  }
  const pickOwn = () => {
    set(q.multiSelect ? { ...a, own: !a.own || !a.text } : { picked: [], text: a.text, own: true })
    requestAnimationFrame(() => own.current?.focus())
  }

  return (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-label={t('AI 的问题')}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement) return
        const d = Number(e.key)
        if (d >= 1 && d <= q.options.length) pick(d - 1)
        else if (d === q.options.length + 1) pickOwn()
        else if (e.key === 'Enter') next()
        else return
        e.preventDefault()
      }}
      // 组件库「提问 · AskCard」（设计稿）：停靠在输入框上方，浅琥珀底 + 一圈淡琥珀边、下面一点投影；
      // 选项不描边，悬停和选中是一层更深的琥珀底，选中的圆点是实心
      className={cn(
        'relative mx-auto flex max-w-(--content-w) flex-col gap-2 rounded-xl bg-ask px-3 py-2.5 shadow-[0_0_0_1px_var(--ask-line),0_6px_18px_-12px_rgb(0_0_0/0.25)] outline-none animate-[pop-in_var(--dur-base)_var(--ease-snap)]',
        className,
      )}
    >
      {/* 手机上标题行放不下几道题的标签：只有标签换到下一行，名字留在第一行、放不下就省略，关闭按钮一直在右上角 */}
      <div className="flex min-w-0 items-center gap-2 text-body max-sm:flex-wrap">
        <span
          aria-hidden
          className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-warning text-micro font-bold text-card"
        >
          ?
        </span>
        <span className="shrink-0 font-semibold text-warning">{label ?? t('需要{who}回答', { who: user })}</span>
        {who && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted max-sm:flex-1">{who}</span>}
        <span className={cn('flex-1', who && 'max-sm:hidden')} />
        {/* 多选跟着标题行，不跟着正文滚走 */}
        {q.multiSelect && (
          <span className="shrink-0 rounded-md bg-card px-1.5 py-0.5 text-caption text-subtle">{t('多选')}</span>
        )}
        {n > 1 && (
          <div role="tablist" className="flex min-w-0 gap-1 overflow-x-auto max-sm:order-last max-sm:basis-full">
            {questions.map((x, i) => (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={i === at}
                onClick={() => setAt(i)}
                className={cn(
                  'flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-caption font-medium transition-colors',
                  i === at ? 'bg-fg text-bg' : 'bg-card text-muted hover:text-fg',
                )}
              >
                {done(answers[i]) ? (
                  <Check className="h-3 w-3 text-success" />
                ) : (
                  <span className="font-mono tabular-nums">{i + 1}</span>
                )}
                <span className="max-w-[120px] truncate">{x.header || t('问题 {n}', { n: i + 1 })}</span>
              </button>
            ))}
          </div>
        )}
        {onClose && (
          <IconButton
            label={closeLabel ?? t('不回答，终止对话')}
            icon={closing ? undefined : X}
            disabled={closing || busy}
            onClick={async () => {
              setClosing(true)
              try {
                await onClose()
              } finally {
                setClosing(false)
              }
            }}
            // 琥珀色浅底上悬停用卡片底，和选项行同一层
            className="-mr-1 hover:bg-card"
          >
            {closing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : undefined}
          </IconButton>
        )}
      </div>
      {/* 问题正文是 AI 写的 Markdown：按约定拆成标题、背景、折叠的细节（QuestionParts） */}
      <QuestionHead key={q.question} text={q.question} teamNames={teamNames ?? NO_NAMES} />
      <div className="-mx-1 flex max-h-[min(46vh,420px)] flex-col gap-0.5 overflow-y-auto">
        {q.options.map((o, i) => (
          <OptionRow
            key={i}
            label={o.label}
            description={o.description}
            rec={i === rec}
            on={a.picked.includes(i)}
            multi={q.multiSelect}
            n={i + 1}
            onPick={() => pick(i)}
          />
        ))}
        {/* 最后一项：自己输入 */}
        <label
          className={cn(
            'group/opt flex min-h-[1.875rem] w-full cursor-text items-center gap-2.5 rounded-lg px-2.5 py-0.5 transition-colors hover:bg-ask-sel',
            a.own && 'bg-ask-sel',
          )}
        >
          <PencilLine className="h-3 w-3 shrink-0 text-subtle" />
          <input
            ref={own}
            value={a.text}
            onFocus={() => !a.own && set(q.multiSelect ? { ...a, own: true } : { picked: [], text: a.text, own: true })}
            onChange={(e) =>
              set(
                q.multiSelect
                  ? { ...a, own: true, text: e.target.value }
                  : { picked: [], own: true, text: e.target.value },
              )
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                next()
              }
            }}
            placeholder={q.options.length ? t('都不合适？自己输入…') : t('输入你的回答…')}
            aria-label={t('自己输入回答')}
            className="h-7 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-subtle"
          />
          <Num n={q.options.length + 1} />
        </label>
      </div>
      {note && <p className="px-2.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">{note}</p>}
      {/* 手机上一行放不下「上一题 / 不回答 / 提交」：换行、靠右，不然提交按钮被挤到屏幕外面 */}
      <div className="flex items-center gap-2 max-sm:flex-wrap max-sm:justify-end">
        {extra && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted"
            title={extra.title}
            disabled={busy}
            onClick={() => void extra.onClick()}
          >
            {extra.label}
          </Button>
        )}
        <span className="flex-1" />
        {/* 多选：已经选了几个，提示可以接着选 */}
        {q.multiSelect && a.picked.length > 0 && (
          <span className="text-caption text-subtle">{t('已选 {n} 个', { n: a.picked.length })}</span>
        )}
        {at > 0 && (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setAt(at - 1)}>
            <ChevronLeft className="h-3.5 w-3.5" />
            {t('上一题')}
          </Button>
        )}
        {/* 跳过和回答都在右下角：次要按钮浅底，只有回答是实心主按钮 */}
        {onSkip && (
          <Button variant="secondary" size="sm" className="h-7 text-xs" onClick={() => void onSkip()} disabled={busy}>
            {skipLabel ?? t('不回答')}
          </Button>
        )}
        <Button
          size="sm"
          className="h-7 text-xs"
          onClick={next}
          disabled={!done(a) || (last && !all) || busy}
          title={last && !all ? t('还有问题没回答') : undefined}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {last ? (submitLabel ?? (n > 1 ? t('提交 {n} 个回答', { n }) : t('提交回答'))) : t('下一题')}
        </Button>
      </div>
    </div>
  )
}
