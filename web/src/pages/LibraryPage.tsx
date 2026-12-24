import { local } from '@/lib/prefs'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/toast'
import { Loader2, Plus, Sparkles } from 'lucide-react'
import type { LibraryCli, LibraryItem } from '@shared/library'
import { libraryName } from '@shared/library'
import { ALL_AGENTS } from '@shared/commands'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { useNav } from '@/lib/data'
import { BUNDLED_COPY, useBundledSkills } from '@/lib/use-bundled-skills'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { cliColor } from '@/lib/cli-style'
import { Modal } from '@/components/ui/modal'
import { ContextMenuItem } from '@/components/ui/menu'
import { ListEmpty, ListGroup, ListItem, ListPane } from '@/components/layout/ListPane'
import { DetailEmpty } from '@/components/layout/Detail'
import { LibraryDetail } from '@/components/library/LibraryDetail'
import { BundledFooter, BundledSkills } from '@/components/library/BundledSkills'
import { BundledDetail, BundledEmpty } from '@/components/library/BundledDetail'
import { AssistDialog } from '@/components/assist/LazyAssistDialog'
import { ScanBadge } from '@/components/ui/scan-findings'

/**
 * 页面上的分页：Skill 和「自带 Skill」。
 * 命令分页按用户要求去掉了（这一页只管 Skill），命令仍可在对话里用 / 调出
 */
type Tab = 'skill' | 'bundled'

/** 新建 Skill 时的模板 */
function template(name: string) {
  return `---\nname: ${name}\ndescription: ${t('一句话说明什么时候该用它')}\n---\n\n${t('在这里写步骤和注意事项。')}\n`
}

/** 分页种类按本地存储记住：切走页面再回来还是原来那一页 */
const TAB_KEY = 'library.tab'
function readTab(): Tab {
  try {
    const v = local.get(TAB_KEY)
    // 以前记下的「命令」分页已经没有了，回到 Skill
    return v === 'bundled' ? v : 'skill'
  } catch {
    return 'skill'
  }
}
function writeTab(tab: Tab) {
  try {
    local.set(TAB_KEY, tab)
  } catch {
    // 隐私模式禁用本地存储时只是不记住，不影响使用
  }
}

export function LibraryPage() {
  const { route, go } = useNav()
  const [tab, setTab] = useState<Tab>(readTab)
  // 地址里写明了是哪一页的（从挂载页点技能名过来、别人发的链接）按地址，不按上次停在哪一页
  const asked = route.sub && (route.sub === BUNDLED_COPY ? 'bundled' : 'skill')
  if (asked && asked !== tab) setTab(asked)
  const [data, setData] = useState<{ clis: LibraryCli[]; items: LibraryItem[] } | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [ai, setAi] = useState(false)
  const [rev, setRev] = useState(0)
  // 自带技能的列表：左栏、右详情共用一份，装到 Agent 后重读（行尾的颜色点跟着变）
  const bundled = useBundledSkills()
  // 地址里只有名字（自带技能不分 Agent）。这里用未过滤的全量找：搜索只过滤左栏，
  // 搜到别的名字时右边开着的那份不能跟着消失（和 Skill 分页同一个口径）
  const bundledPicked = tab === 'bundled' ? bundled.items?.find((i) => i.name === route.id) : undefined

  const load = () =>
    api
      .library('skill')
      .then((d) => {
        setData(d)
        setError('')
      })
      .catch((e) => setError((e as Error).message))
  /**
   * 换分页：清掉地址里的选中项，再换种类。
   * 清地址放在这个动作上（不放 effect 里）：挂载时不能清，否则刷新或从链接打开会丢掉地址里的那一项；
   * 也不好用「effect 首次执行」判断——StrictMode 下开发模式的 effect 会跑两遍，第二遍就当成「换分页」把地址清了。
   */
  const pickTab = (next: Tab) => {
    if (next === tab) return
    // 上一页选中的名字在新一页没有意义（自带 Skill 和已装的 Skill 是两份列表），清掉让新列表自己选第一项
    if (route.id) go({ page: 'library' })
    setTab(next)
  }
  useEffect(() => {
    setData(null)
    setQuery('')
    writeTab(tab)
    void load()
    // load 每次渲染都是新的函数，只在切换分页时重新读（自带 Skill 装完后回到 Skill 页要看到新装的）
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  // 过滤后的项，按 Agent 分组：从左栏就能看出哪些装在哪个 CLI 里
  const hits = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (data?.items ?? []).filter((i) => !q || `${i.name} ${i.description}`.toLowerCase().includes(q))
  }, [data, query])
  // 同名的合成一条（面板里的那份排第一），再分两组：面板里的，和只在某个 Agent 自己目录里的（只读，可以收进面板）
  const groups = useMemo(() => {
    const byName = new Map<string, LibraryItem[]>()
    for (const i of hits) byName.set(i.name, [...(byName.get(i.name) ?? []), i])
    const all = [...byName.values()]
    const inPanel = (c: LibraryItem[]) => c.some((i) => i.cli === ALL_AGENTS)
    return [
      { id: 'panel', label: t('面板里的'), list: all.filter(inPanel) },
      { id: 'agent', label: t('Agent 自己目录里的'), list: all.filter((c) => !inPanel(c)) },
    ].filter((g) => g.list.length)
  }, [hits])
  const cliName = (id: string) => data?.clis.find((c) => c.id === id)?.name ?? id

  // 地址里的名字（和可选的 Agent）决定选中项；不在列表里（例如刚删掉）就回第一项。
  // 这里用未过滤的全量算：搜索只过滤左栏，搜到别的名字时右边开的那个技能不能跟着消失
  const same = (data?.items ?? []).filter((i) => i.name === route.id)
  const shown = same.find((i) => i.cli === route.sub) ?? same[0] ?? null
  useEffect(() => {
    // 搜索只是过滤：搜完清空还要回到原来那一项，不能在这期间改地址
    if (tab === 'bundled' || query || !data || !hits.length || shown) return
    go({ page: 'library', id: hits[0].name, sub: hits[0].cli })
    // 只在地址和列表对不上时纠正一次；go、hits 每次渲染都是新的，不放进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [data, hits.length, shown, route.id, tab, query])

  // 自带技能也一样：进这一页、或者选中的那份没了，就打开第一项（搜索时不改，和上面同一个口径）
  useEffect(() => {
    if (tab !== 'bundled' || query || !bundled.items?.length || bundledPicked) return
    go({ page: 'library', id: bundled.items[0].name })
    // 只在地址和列表对不上时纠正一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [bundled.items, bundledPicked, tab, query])

  return (
    <>
      <ListPane
        title={t('Skills')}
        // 自带技能的点数来自它自己的列表（Skill 分页里没有读那份数据）
        count={tab === 'bundled' ? (bundled.items?.length ?? 0) : (data?.items.length ?? 0)}
        onNew={() => setCreating(true)}
        hideNew={tab === 'bundled'}
        compact
        // 新建、AI 创建收进一个「＋」菜单，头部只留一个按钮
        newMenu={[
          { label: t('新建 Skill'), icon: Plus, onSelect: () => setCreating(true) },
          {
            label: t('AI 创建 Skill'),
            icon: Sparkles,
            hint: t('描述需求，让本机 Agent 写 Skill'),
            onSelect: () => setAi(true),
            disabled: !data,
          },
        ]}
        query={query}
        onQuery={setQuery}
        placeholder={t('搜索名字和说明')}
        tabs={
          // 两页并排摆出来：原来是下拉框，看不出还有「自带 Skill」这一页
          <Segmented
            fill
            size="sm"
            label={t('种类')}
            value={tab}
            onChange={pickTab}
            options={[
              { id: 'skill', label: t('我的 Skill') },
              { id: 'bundled', label: t('自带 Skill') },
            ]}
          />
        }
        footer={
          tab === 'bundled' ? (
            <BundledFooter onChanged={() => void bundled.load()} />
          ) : (
            <p className="text-footnote leading-relaxed text-subtle">
              {t(
                '你的技能存在面板里，面板启动的 Agent 都能用；在面板外也要用的，去「设置 → Agent → 挂载到 Agent」勾上。各 Agent 自己目录里的只读，可以收进面板。',
              )}
            </p>
          )
        }
      >
        {tab === 'bundled' ? (
          <BundledSkills
            query={query}
            items={bundled.items}
            error={bundled.error}
            picked={route.id}
            onPick={(name) => go({ page: 'library', id: name })}
          />
        ) : error ? (
          <p className="px-2 py-6 text-body text-warning">{t('读取失败：{error}', { error })}</p>
        ) : !data ? (
          <p className="px-2 py-6 text-body text-subtle">{t('读取中…')}</p>
        ) : !hits.length ? (
          <ListEmpty>
            {query ? t('没有符合的{kind}。', { kind: 'Skill' }) : t('还没有，点右上角的 ＋ 新建。')}
          </ListEmpty>
        ) : (
          groups.map((g) => (
            <ListGroup
              key={g.id}
              label={g.label}
              groupId={g.id}
              header={<span className="px-2 text-caption text-subtle">{g.label}</span>}
            >
              {g.list.map((copies) => {
                const i = copies[0]
                // 色点只标 Agent 自己目录里的那几份：面板里的那份由分组说明
                const own = copies.filter((c) => c.cli !== ALL_AGENTS)
                return (
                  <ListItem
                    key={i.name}
                    compact
                    selected={shown?.name === i.name}
                    onClick={() => go({ page: 'library', id: i.name, sub: i.cli })}
                    leading={<Sparkles className="h-4 w-4 shrink-0 text-accent-text" />}
                    title={i.name}
                    subtitle={i.description || t('没有说明')}
                    monoSubtitle={false}
                    trailing={
                      <span
                        className="flex shrink-0 items-center gap-1"
                        title={
                          own.length
                            ? t('{cli} 自己的目录里也有', { cli: own.map((c) => cliName(c.cli)).join(t('、')) })
                            : undefined
                        }
                      >
                        {/* 配置安全扫描有中级以上的发现：几份里最严重的那份 */}
                        <ScanBadge summary={worstScan(copies)} className="mr-1" />
                        {own.map((c) => (
                          <span
                            key={c.cli}
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: cliColor(c.cli) }}
                          />
                        ))}
                      </span>
                    }
                    menu={
                      <ContextMenuItem onSelect={() => setCreating(true)}>
                        <Plus className="h-4 w-4" />
                        {t('新建')}
                      </ContextMenuItem>
                    }
                  />
                )
              })}
            </ListGroup>
          ))
        )}
      </ListPane>

      {tab === 'bundled' ? (
        bundledPicked ? (
          <BundledDetail key={bundledPicked.name} item={bundledPicked} onChanged={() => void bundled.load()} />
        ) : (
          <BundledEmpty />
        )
      ) : shown ? (
        <LibraryDetail
          key={`${shown.name}:${shown.cli}`}
          item={shown}
          clis={data?.clis ?? []}
          same={same}
          revision={rev}
          onChanged={() => {
            setRev((n) => n + 1)
            void load()
          }}
          onDeleted={() => go({ page: 'library' })}
          onPickCli={(cli) => go({ page: 'library', id: shown.name, sub: cli })}
        />
      ) : (
        !data || (
          <DetailEmpty icon={<Sparkles className="h-6 w-6" />} title={t('还没有{kind}', { kind: 'Skill' })}>
            <p>{t('在左边选一项，或新建一个：存在面板里，面板启动的 Agent 都能用。')}</p>
            <Button className="mt-5" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              {t('新建')}
            </Button>
          </DetailEmpty>
        )
      )}

      {data && creating && tab !== 'bundled' && (
        <CreateDialog
          taken={data.items}
          onClose={() => setCreating(false)}
          onDone={(created) => {
            setCreating(false)
            void load()
            if (created) go({ page: 'library', id: created.name, sub: created.cli })
          }}
        />
      )}
      {data && (
        <AssistDialog
          open={ai}
          onOpenChange={setAi}
          kind="skill"
          onApply={async (p) => {
            if (p.kind !== 'skill') return
            await api.saveLibraryFile({
              cli: ALL_AGENTS,
              kind: 'skill',
              name: p.name,
              content: p.content,
              create: true,
            })
            toast.success(t('已创建「{name}」，存在面板里', { name: p.name }))
            void load()
            go({ page: 'library', id: p.name, sub: ALL_AGENTS })
          }}
        />
      )}
    </>
  )
}

function CreateDialog({
  taken,
  onClose,
  onDone,
}: {
  taken: LibraryItem[]
  onClose: () => void
  /** 创建成功后把新建的那一项交给页面去选中 */
  onDone: (created?: { name: string; cli: string }) => void
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const valid = libraryName('skill', name)
  // 只和面板里的比：Agent 自己目录里有同名的不挡（那是另一份，面板不管）
  const dup = taken.some((i) => i.name === name && i.cli === ALL_AGENTS)
  const create = async () => {
    setBusy(true)
    try {
      await api.saveLibraryFile({ cli: ALL_AGENTS, kind: 'skill', name, create: true, content: template(name) })
      onDone({ name, cli: ALL_AGENTS })
    } catch (e) {
      toast.error((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('新建 Skill')}
      footer={
        <>
          <span className="flex-1 text-footnote text-warning">{dup ? t('面板里已经有同名的了') : ''}</span>
          <Button variant="secondary" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button onClick={create} disabled={!valid || dup || busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('创建')}
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-body font-medium">{t('名字')}</span>
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value.trim())}
          placeholder="commit-message"
          className="font-mono"
        />
        <span className="text-footnote text-subtle">
          {name && !valid ? t('只能用字母、数字、. _ -，以字母或数字开头') : t('用来调用它的名字，创建后不能改')}
        </span>
      </label>
      <p className="text-footnote leading-relaxed text-subtle">
        {t(
          '存在面板里，面板启动的 Agent 每轮都带上，不放进 Agent 自己的目录。想在面板外也用，建好以后去设置 →「挂载到 Agent」勾上它。',
        )}
      </p>
    </Modal>
  )
}

/** 同名的几份里扫描结果最严重的一份（先比高级条数，再比中级） */
function worstScan(copies: LibraryItem[]) {
  return copies
    .map((c) => c.scan)
    .filter((x) => !!x)
    .sort((a, b) => b.high - a.high || b.medium - a.medium)[0]
}
