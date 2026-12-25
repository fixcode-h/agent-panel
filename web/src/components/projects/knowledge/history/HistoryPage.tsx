import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2, MessagesSquare } from 'lucide-react'
import type { Project } from '@shared/schema'
import { bgJobsContract } from '@shared/api-contract/bg-jobs'
import { t } from '@shared/i18n'
import type { HistoryEdit, HistoryItem, HistoryScan, HistoryView } from '@shared/knowledge/history/types'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { historyApi } from '@/lib/api-experience'
import { useData, useNav } from '@/lib/data'
import { useBgJobs } from '@/lib/live/bg-jobs'
import { onResourceChanged } from '@/lib/live/changed'
import { toast } from '@/lib/toast'
import { appendDraft } from '@/components/chat/draft'
import { PageFrame } from '@/components/library/parts'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyPanel, PaneEmpty } from '@/components/ui/empty-panel'
import { Progress } from '@/components/ui/progress'
import { StopButton } from '@/components/ui/stop-button'
import { HistoryEditModal } from './HistoryEditModal'
import { DoneList, Folded, Group, PickList, SideList, type ItemActs } from './HistoryItems'
import { dayText, foldedOf, inOrder, keptRate, moneyText, payText, toPick } from './history-text'
import { useKept } from './kept'

/**
 * 从以前的对话里找（#/projects/<项目>/experience/history）：用便宜的模型看一遍以前的对话，把用户纠正过 Agent 的地方列出来，
 * 由用户勾哪些记成教训、经验。花钱的只有「开始找」「再往前找」「再看一次」「再合并一次」，点之前都写着用谁、大约多少钱
 */
export function HistoryPage({ project }: { project: Project }) {
  const { go } = useNav()
  const { setProjects } = useData()
  const {
    data: view,
    error,
    set,
    reload,
  } = useResource(() => historyApi.view(project.id), {
    deps: [project.id],
    changed: { what: 'knowledge-history', key: project.id },
  })
  // 点「换个模型」改完设置回来：用谁、能不能跑、多少钱都跟着变
  useEffect(() => onResourceChanged('settings', undefined, () => void reload()), [reload])
  const [busy, setBusy] = useState(false)
  // 只记用户动过的：新找到的、恢复回来的按默认
  const [touched, touch] = useKept(`${project.id}/picked`)
  const [opened, open] = useKept(`${project.id}/open`)
  const [editing, setEditing] = useState<HistoryItem>()
  const [failed, setFailed] = useState<{ title: string; why: string }[]>([])

  /** 做一件事：期间按钮都禁用，失败弹出原因；返回做成了没有 */
  const act = async (fn: () => Promise<HistoryView>): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    try {
      set(await fn())
      return true
    } catch (e) {
      toast.error((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  const scan = (mode: HistoryScan['mode']) => void act(() => historyApi.scan(project.id, mode))

  const items = inOrder(view?.items ?? [])
  const { isPicked, lessons, facts, picked, unseen } = useMemo(
    () => toPick(view?.items ?? [], touched, project.lessons),
    [view?.items, touched, project.lessons],
  )
  /** 折着没列出来、又默认勾上了的：用户还没看过 */
  const unread = [...foldedOf(lessons, !!opened.lessons), ...foldedOf(facts, !!opened.facts)].filter(isPicked)

  const record = () => {
    // 没看过的不替他记：先展开，看完再点一次
    if (unread.length) {
      open('lessons', true)
      open('facts', true)
      toast.info(t('还有 {n} 条没看过，已经展开，看完再点「记下」', { n: unread.length }))
      const first = unread[0].id
      requestAnimationFrame(() =>
        document.querySelector(`[data-history-item="${first}"]`)?.scrollIntoView({ block: 'center' }),
      )
      return
    }
    void act(async () => {
      const r = await historyApi.record(
        project.id,
        picked.map((i) => i.id),
      )
      const p = r.project
      if (p) setProjects((ps) => ps.map((x) => (x.id === p.id ? p : x)))
      if (r.ok) toast.success(t('记下了 {n} 条，之后的对话就会用上', { n: r.ok }))
      setFailed(r.failed)
      return r.view
    })
  }

  const acts: ItemActs = {
    busy,
    openQuote: (q) => go({ page: 'projects', id: project.id, sub: q.task, msg: q.msg }),
    edit: async (id: string, e: HistoryEdit) => {
      const ok = await act(() => historyApi.edit(project.id, id, e))
      // 挪上来、恢复回来的排在哪都要看得见；原来全列着的那一组也不因为多了一条又折回去
      if (ok && (e.kind || e.state === 'new')) {
        open('lessons', true)
        open('facts', true)
      }
      return ok
    },
    openEditor: setEditing,
    toPanel: view?.panelProject
      ? (i) => {
          const id = view.panelProject!
          // 接在草稿后面，不盖掉用户在面板项目里正写着的。交给 Agent 的话，不翻译
          const said = i.quotes.map((q) => `- ${dayText(q.at)}「${q.text}」`).join('\n')
          const who = i.who ? `（${i.who}）` : ''
          appendDraft(
            `new:project:${id}`,
            `面板有个问题要改：${i.title}${who}\n我在「${project.name}」里说过：\n${said}`,
          )
          go({ page: 'projects', id })
        }
      : undefined,
  }

  // 一个都没看成的还停在开始页：不说「看过 0 个、没有找到」
  const started = !!view && (view.seen > 0 || items.length > 0)
  const running = !!view?.running
  const more = view && view.next > 0 && !view.blocked
  return (
    <PageFrame
      align="left"
      title={t('从以前的对话里找')}
      back={{ label: t('知识'), onClick: () => go({ page: 'projects', id: project.id, sub: 'experience' }) }}
      intro={
        view && started && !running
          ? summaryText(view)
          : t('看你以前在这个项目的对话里说过的话，挑出你纠正过 Agent 的地方，由你勾哪些记下来，下次不用再说一遍。')
      }
      actions={
        view &&
        started &&
        !running && (
          <>
            {more && (
              <Button variant="secondary" disabled={busy} onClick={() => scan('more')}>
                {t('再往前找 {n} 个', { n: view.next })}
                <About view={view} mode="more" />
              </Button>
            )}
            <Button disabled={busy || !picked.length} onClick={record}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {t('记下选中的 {n} 条', { n: picked.length })}
            </Button>
          </>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-5" data-history-page={running ? 'running' : started ? 'list' : 'start'}>
        {error && <p className="text-footnote text-danger">{error.message}</p>}
        {!view ? (
          !error && <Loader2 className="h-4 w-4 animate-spin text-subtle" />
        ) : running ? (
          <Running id={view.running!} found={items.length} />
        ) : !started ? (
          <>
            {view.last?.error && <Notice text={t('上次没做成：{why}', { why: view.last.error })} />}
            <Start view={view} busy={busy} onScan={scan} />
          </>
        ) : (
          <>
            <Notices view={view} busy={busy} onScan={scan} failed={failed} />
            {!items.length && !view.failed.length && (
              <EmptyPanel size="md">{t('看过的对话里没有找到你纠正 Agent 的地方。')}</EmptyPanel>
            )}
            {unseen > 0 && (
              <Notice
                text={t(
                  '勾上的里有 {n} 条在新对话开头放不下，Agent 看不到：没写管哪些文件、命令的只能在那里提醒。点「改」写上，或者记下后到教训里把最要紧的置顶。',
                  { n: unseen },
                )}
              />
            )}
            {lessons.length > 0 && (
              <Group title={t('可以记成教训')} note={t('{n} 处', { n: lessons.length })}>
                <PickList
                  items={lessons}
                  isPicked={isPicked}
                  onPick={touch}
                  all={!!opened.lessons}
                  onAll={() => open('lessons', true)}
                  acts={acts}
                />
              </Group>
            )}
            {facts.length > 0 && (
              <Group title={t('可以记成经验')} note={t('{n} 处，东西在哪、怎么跑这类', { n: facts.length })}>
                <PickList
                  items={facts}
                  isPicked={isPicked}
                  onPick={touch}
                  all={!!opened.facts}
                  onAll={() => open('facts', true)}
                  acts={acts}
                />
              </Group>
            )}
            <Rest items={items} acts={acts} />
          </>
        )}
      </div>
      {editing && (
        <HistoryEditModal
          key={editing.id}
          item={editing}
          onClose={() => setEditing(undefined)}
          onSave={(e) => acts.edit(editing.id, e)}
        />
      )}
    </PageFrame>
  )
}

/** 不用勾的几组 */
function Rest({ items, acts }: { items: HistoryItem[]; acts: ItemActs }) {
  const of = (kind: HistoryItem['kind']) => items.filter((i) => i.state === 'new' && i.kind === kind)
  const known = of('known')
  const panel = of('panel')
  const once = of('once')
  const dropped = items.filter((i) => i.state === 'dropped')
  const recorded = items.filter((i) => i.state === 'recorded')
  const { kept, percent } = keptRate(items)
  return (
    <>
      {known.length > 0 && (
        <Group title={t('技能或说明里已经写了')} note={t('{n} 处，不用再记', { n: known.length })}>
          <SideList items={known} acts={acts} />
        </Group>
      )}
      {panel.length > 0 && (
        <Group title={t('是面板或工具的问题')} note={t('{n} 处，记教训管不住', { n: panel.length })}>
          <SideList items={panel} acts={acts} />
        </Group>
      )}
      {(once.length > 0 || dropped.length > 0 || recorded.length > 0) && (
        <div className="flex min-w-0 flex-col gap-3">
          {once.length > 0 && (
            <Folded title={t('只管那一次的 {n} 处，没记', { n: once.length })}>
              <SideList items={once} acts={acts} />
            </Folded>
          )}
          {recorded.length > 0 && (
            <Folded title={t('已经记下 {n} 条，占找到的能记的 {p}%', { n: kept, p: percent })}>
              <DoneList items={recorded} acts={acts} />
            </Folded>
          )}
          {dropped.length > 0 && (
            <Folded title={t('你说记错了的 {n} 处', { n: dropped.length })}>
              <DoneList items={dropped} acts={acts} />
            </Folded>
          )}
        </div>
      )}
    </>
  )
}

/** 看过几个、找到几处、花了多少；还能接着找的写清这次用谁（可能和上次的不是同一个） */
function summaryText(v: HistoryView): string {
  const cost = moneyText(v.cost)
  const again = !v.blocked && (v.next > 0 || v.failed.length > 0 || v.items.some((i) => !i.sorted))
  return [
    t('看过 {n} 个对话，找到 {m} 处你纠正过 Agent 的地方。', { n: v.seen, m: v.items.length }),
    cost && t('一共花了约 {money}。', { money: cost }),
    again
      ? v.account
        ? t('接着找用 {by} 登录的账号，算在它的额度里。', { by: v.by })
        : t('接着找用 {by}，内容只发给这个模型。', { by: v.by })
      : v.last?.by && t('用的是 {by}，内容只发给这个模型。', { by: v.last.by }),
  ]
    .filter(Boolean)
    .join('')
}

/** 按钮上的「（约 ¥0.12）」：点之前就知道这一下要花多少 */
function About({ view, mode }: { view: HistoryView; mode: HistoryScan['mode'] }) {
  const money = moneyText(view.estimate[mode])
  return money ? t('（约 {money}）', { money }) : null
}

/** 换成别的模型：去设置里改，改完这一页自己跟上 */
function ChangeModel({ size }: { size?: 'sm' }) {
  const { openSettings } = useNav()
  return (
    <Button size={size} variant="ghost" onClick={() => openSettings('experience')}>
      {t('换个模型')}
    </Button>
  )
}

type OnScan = (mode: HistoryScan['mode']) => void

/** 还没找过，或者找了一个都没看成：写清会看什么、发给谁、大约多少钱，用户点了才开始 */
function Start({ view, busy, onScan }: { view: HistoryView; busy: boolean; onScan: OnScan }) {
  const again = view.failed.length
  if (!view.next && !again)
    return (
      <PaneEmpty icon={MessagesSquare} title={t('还没有可以看的对话')}>
        {t('在这个项目里和 Agent 聊过以后再来；还在跑的对话等它停下来再看。')}
      </PaneEmpty>
    )
  const button = (label: string, mode: HistoryScan['mode'], variant?: 'secondary') => (
    <Button variant={variant} disabled={busy || !!view.blocked} onClick={() => onScan(mode)}>
      {busy && !variant && <Loader2 className="h-4 w-4 animate-spin" />}
      {label}
      {again > 0 && view.next > 0 && <About view={view} mode={mode} />}
    </Button>
  )
  return (
    <PaneEmpty
      icon={MessagesSquare}
      title={
        view.next ? t('看最近 {n} 个对话', { n: view.next }) : t('上次有 {n} 个对话没看成', { n: view.failed.length })
      }
    >
      <p>
        {payText(view, view.next ? 'more' : 'retry')}
        {t('你说过的话和 Agent 改了哪些文件会发给这个模型，不发给别处；找到的先列出来，你勾了才记。')}
      </p>
      {view.blocked && <p className="mt-2 text-danger">{view.blocked}</p>}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {/* 上次没看成的先再看一次：多半是余额、密钥、网络，修好了就能接着来 */}
        {again > 0 && button(t('再看一次'), 'retry')}
        {view.next > 0 && button(t('开始找'), 'more', again ? 'secondary' : undefined)}
        <ChangeModel />
      </div>
    </PaneEmpty>
  )
}

/** 正在找：看到第几个、找到几处；离开这一页照样在后台跑 */
function Running({ id, found }: { id: string; found: number }) {
  const [jobs] = useBgJobs()
  const job = jobs.find((j) => j.id === id)
  const cancel = async () => {
    try {
      const r = await call(bgJobsContract.cancel, { params: { id }, body: {} })
      if (!r.ok) toast.error(r.info)
      return r.ok
    } catch (e) {
      toast.error((e as Error).message)
      return false
    }
  }
  return (
    <Card className="flex flex-col gap-3 px-4 py-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-text" />
        <span className="min-w-0 flex-1 text-body font-medium">
          {job?.phase || t('看以前的对话')}
          {!!job?.total && (
            <span className="ml-2 font-normal text-subtle">
              {job.done ?? 0} / {job.total}
            </span>
          )}
        </span>
        <StopButton withText label={t('停止找')} tip={t('停下来，已经找到的留着，之后可以接着找')} onStop={cancel} />
      </div>
      <Progress label={t('看以前的对话')} value={job?.done ?? 0} max={job?.total ?? 1} indeterminate={!job?.total} />
      <p className="text-footnote text-subtle">
        {t('已经找到 {n} 处。可以离开这一页，它在后台接着找，找完回来勾。', { n: found })}
      </p>
    </Card>
  )
}

/** 没做完的、没做成的：写清原因和下一步，按钮就在旁边 */
function Notices({
  view,
  busy,
  onScan,
  failed,
}: {
  view: HistoryView
  busy: boolean
  onScan: OnScan
  failed: { title: string; why: string }[]
}) {
  const { last } = view
  const unsorted = view.items.some((i) => !i.sorted)
  const button = (label: string, mode: HistoryScan['mode']) => (
    <Button size="sm" variant="secondary" disabled={busy || !!view.blocked} onClick={() => onScan(mode)}>
      {label}
      <About view={view} mode={mode} />
    </Button>
  )
  return (
    <>
      {view.blocked && (
        <Notice text={t('现在没法接着找：{why}', { why: view.blocked })} action={<ChangeModel size="sm" />} />
      )}
      {last?.stop === 'failed' && (
        <Notice
          text={t('看了 {done} / {total} 个就停了：{why}', {
            done: last.done,
            total: last.total,
            why: last.error ?? '',
          })}
          action={
            <>
              {view.failed.length > 0 && button(t('再看一次'), 'retry')}
              {!view.blocked && <ChangeModel size="sm" />}
            </>
          }
        />
      )}
      {last?.stop === 'canceled' && (
        <Notice text={t('你停下来了，看了 {done} / {total} 个。', { done: last.done, total: last.total })} />
      )}
      {view.failed.length > 0 && last?.stop !== 'failed' && (
        <Notice
          text={t('{n} 个对话没看成：{list}', {
            n: view.failed.length,
            list: view.failed
              .slice(0, 3)
              .map((f) => `「${f.title}」${f.error}`)
              .join('；'),
          })}
          action={button(t('再看一次'), 'retry')}
        />
      )}
      {unsorted && (
        <Notice
          text={[
            t('有些还没合并重复的，也没和说明文件、技能对过。'),
            last?.error && !last.stop ? t('上次没做成：{why}', { why: last.error }) : '',
          ].join('')}
          action={button(t('合并一次'), 'sort')}
        />
      )}
      {failed.length > 0 && (
        <Notice
          text={t('{n} 条没记下：{list}', {
            n: failed.length,
            list: failed.map((f) => `「${f.title}」${f.why}`).join('；'),
          })}
        />
      )}
    </>
  )
}

const Notice = ({ text, action }: { text: string; action?: React.ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-warning">
    <span className="min-w-0 grow basis-60 [overflow-wrap:anywhere]">{text}</span>
    {action && <span className="flex items-center gap-1">{action}</span>}
  </div>
)
