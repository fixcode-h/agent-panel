import { Suspense, useEffect, useState } from 'react'
import type { Settings } from '@shared/schema'
import { t } from '@shared/i18n'
import { useData } from '@/lib/data'
import { useModelCatalog } from '@/lib/model-catalog'
import { Modal } from '@/components/ui/modal'
import * as pp from '@/plugins/PluginParamsNav'
import { usePlugins } from '@/plugins/registry'
import { McpNav, mcpPage, useMcpPages } from '@/components/settings/mcp/McpNav'
import { SaveIndicator } from '@/components/layout/Detail'
import { StylesSettings } from '@/components/settings/StylesSettings'
import { ApiSection } from '@/components/settings/ApiSection'
import { TagsSection } from '@/components/settings/TagsSection'
import { NetworkSection } from '@/components/settings/NetworkSection'
import { FontSection } from '@/components/settings/FontSection'
import { MotionSection } from '@/components/settings/motion/MotionSection'
import { UiStateSection } from '@/components/settings/UiStateSection'
import { ShortcutsSection } from '@/components/settings/ShortcutsSection'
import { ProjectCategoryList } from '@/components/projects/ProjectCategoryList'
import { DialogCloseButton } from '@/components/ui/dialog-nav'
import { PageTabsSlot, SectionToc, setSectionScroll } from '@/components/settings/section-nav'
import { SettingsSearchResults } from '@/components/settings/SettingsSearch'
import { CliSection } from '@/components/settings/CliSection'
import { GeneralSection } from '@/components/settings/GeneralSection'
import { DefaultAgentSection } from '@/components/settings/DefaultAgentSection'
import { SummarySettingsSection } from '@/components/settings/SummarySettingsSection'
import { AgentSubNav, SettingsMainNav } from '@/components/settings/SettingsNav'
import {
  cliPage,
  sectionOf,
  sectionShown,
  sectionsFor,
  showsSaveStatus,
  type Section,
} from '@/components/settings/settings-sections'
import { generalChecks, type GeneralChecks, type GeneralDraft } from '@/components/settings/general-draft'
import type { SettingsForm } from '@/components/settings/settings-value'
import { useSettingsForm, type SetPart } from '@/components/settings/use-settings-form'
import { useCliDrafts, type CliDrafts } from '@/components/settings/use-cli-drafts'
import { useSettingsSearch } from '@/components/settings/use-settings-search'
import {
  UpdateSection,
  DataSection,
  UsageSection,
  PluginsSection,
  PluginParamsSection,
  KnowledgeSettingsSection,
  ChatMemorySection,
  HooksSection,
  GrantsSection,
  AgentToolsSection,
  IntegrationsSection,
  DeploySection,
  MountsSection,
  MarkdownSection,
  ComponentsSection,
  McpSection,
} from '@/components/settings/lazy-sections'

/**
 * 各分区共用的东西，显式传给 SettingsContent：草稿都在设置页上（切页不丢、一起自动保存），
 * 每个分区只取自己那一块来读写。
 */
interface SectionCtx {
  form: SettingsForm
  setPart: SetPart
  general: GeneralDraft
  checks: GeneralChecks
  patchGeneral: (p: Partial<GeneralDraft>) => void
  saveNow: () => Promise<void>
  cli: CliDrafts
  catalog: ReturnType<typeof useModelCatalog>
  onSection: (s: string) => void
  /** 节的原始 id：合并过的页按它选页签（「知识」的 experience / knowledge） */
  section: string
}

function SettingsBody({
  initial,
  section,
  onSection,
}: {
  initial: Settings
  section: string
  onSection: (s: string) => void
}) {
  const { clis, refreshClis } = useData()
  const { draft, setDraft, setPart, save, status } = useSettingsForm(initial)
  const { general, form } = draft
  const patchGeneral = (p: Partial<GeneralDraft>) => setDraft('general')((g) => ({ ...g, ...p }))
  const cli = useCliDrafts({ draft, setDraft, clis, refreshClis })
  const pluginPages = pp.usePluginParamPages()
  const mcpPages = useMcpPages()
  const { rows: plugins } = usePlugins()
  const SECTIONS = sectionsFor(cli.ordered, pluginPages, mcpPages).filter((s) => sectionShown(s.id, plugins))
  const catalogInfo = useModelCatalog()

  const checks = generalChecks(general)

  const cur = SECTIONS.find((s) => s.id === sectionOf(section)) ?? SECTIONS[0]
  const inCli = cliPage(cur)
  const inPlugin = pp.pluginParamsPage(cur.id)
  const search = useSettingsSearch({ sections: SECTIONS, defCli: cli.defCli, onSection })
  const { searching, hits } = search
  const ctx: SectionCtx = {
    form,
    setPart,
    general,
    checks,
    patchGeneral,
    saveNow: save,
    cli,
    catalog: catalogInfo,
    onSection,
    section,
  }

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <SettingsMainNav
        sections={SECTIONS}
        cur={cur}
        inCli={inCli}
        inPlugin={inPlugin}
        search={search}
        pluginPages={pluginPages}
        onSection={onSection}
      />

      {/* 二级列表和内容：窗口不够宽时上下排，内容不被两列导航挤窄（分界见 SubNav） */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col min-[1200px]:flex-row">
        {inCli && !searching && <AgentSubNav sections={SECTIONS} cur={cur} cli={cli} onSection={onSection} />}

        {inPlugin && !searching && <pp.PluginParamsNav pages={pluginPages} current={cur.id} onSection={onSection} />}

        {mcpPage(cur.id) && !searching && <McpNav current={cur.id} onSection={onSection} />}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center gap-3 px-5 pt-5 pb-4 md:px-9 md:pt-6">
            <h2 className="min-w-0 flex-1 truncate font-serif text-title font-semibold tracking-tight">
              {searching ? t('搜索设置') : cur.label}
              {searching && hits.length > 0 && (
                <span className="ml-2.5 font-sans text-body font-normal tracking-normal text-subtle">
                  {t('{n} 项', { n: hits.length })}
                </span>
              )}
            </h2>
            {showsSaveStatus(cur, status.status, !checks.stepTimeoutMinutes.ok) && (
              <SaveIndicator
                {...status}
                invalid={checks.stepTimeoutMinutes.ok ? undefined : t('超时时间需要是 0 到 1440 的整数')}
              />
            )}
            <DialogCloseButton label={t('关闭设置')} />
          </header>
          {/* 页面自己的一级页签先排（PageTabs 渲染进这个槽），再是本页小节导航（见 section-nav.tsx） */}
          {!searching && <PageTabsSlot />}
          {/* 这一节有多个小节时，标题下面多一条页内导航 */}
          {!searching && <SectionToc />}
          {/* 改这里的 pb-12 / px-5 / md:px-9 时要同步 DeploySection 吸底操作栏的偏移，不然栏下面会漏出列表 */}
          <div
            ref={setSectionScroll}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-12 [scrollbar-gutter:stable] md:px-9"
          >
            {searching && (
              <SettingsSearchResults
                groups={search.hitGroups}
                terms={search.terms}
                query={search.query}
                active={search.hit}
                onActive={search.setHit}
                onPick={search.pick}
              />
            )}
            {/* 搜索时各页照常挂着、只是藏起来：切回来时没保存的输入、读好的数据都还在 */}
            <div hidden={searching}>
              <SettingsContent cur={cur} inPlugin={inPlugin} ctx={ctx} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 按当前页挂对应的分区。每个分区只拿自己那一块设置和对应的 setter。
 * 「cur.id === 'xxx' && …」的写法别改：设置搜索的索引按它判断每一行属于哪一页（scripts/lib/settings-index.mjs）。
 */
function SettingsContent({ cur, inPlugin, ctx }: { cur: Section; inPlugin: boolean; ctx: SectionCtx }) {
  const { form, setPart, cli, onSection } = ctx
  const { appearance } = form
  return (
    <Suspense fallback={null}>
      {cur.id === 'styles' && <StylesSettings />}
      {cur.id === 'fonts' && <FontSection value={appearance} onChange={setPart('appearance')} />}
      {cur.id === 'markdown' && <MarkdownSection value={appearance} onChange={setPart('appearance')} />}
      {cur.id === 'components' && <ComponentsSection value={appearance} onChange={setPart('appearance')} />}
      {cur.id === 'motion' && <MotionSection value={appearance} onChange={setPart('appearance')} />}
      {cur.id === 'ui-state' && <UiStateSection />}
      {cur.id === 'shortcuts' && <ShortcutsSection value={form.elementPicker} onChange={setPart('elementPicker')} />}
      {cur.id === 'network' && (
        <NetworkSection
          enabled={form.networkProxyEnabled}
          proxy={form.proxy}
          onChange={({ enabled, proxy: url }) => {
            setPart('networkProxyEnabled')(enabled)
            setPart('proxy')(url)
          }}
          sources={form.githubSources}
          onSourcesChange={setPart('githubSources')}
        />
      )}
      {cur.id === 'apis' && <ApiSection apis={form.apis} onChange={setPart('apis')} />}
      {cur.id === 'integrations' && <IntegrationsSection />}
      {cur.id === 'hooks' && <HooksSection />}
      {cur.id === 'agent-tools' && <AgentToolsSection />}
      {cur.id === 'grants' && <GrantsSection value={form.grantRemember} onChange={setPart('grantRemember')} />}
      {cur.id === 'chat-memory' && <ChatMemorySection />}
      {cur.id === 'summary' && <SummarySettingsSection />}
      {cur.id === 'general' && (
        <GeneralSection
          value={ctx.general}
          checks={ctx.checks}
          onChange={ctx.patchGeneral}
          elementPicker={form.elementPicker}
          onSection={onSection}
          saveNow={ctx.saveNow}
        />
      )}

      {cur.id === 'models' && (
        <DefaultAgentSection
          cli={cli}
          apis={form.apis}
          modelCatalog={form.modelCatalog}
          onModelCatalog={setPart('modelCatalog')}
          catalog={ctx.catalog}
          onSection={onSection}
        />
      )}

      {cur.cli && (
        <CliSection
          key={cur.cli.id}
          def={cur.cli}
          draft={cli.drafts[cur.cli.id]}
          status={cli.statusOf(cur.cli.id)}
          isDefault={cli.defCli === cur.cli.id}
          onChange={(d) => cli.setDrafts((ds) => ({ ...ds, [cur.cli!.id]: d }))}
          onDetect={cli.detect}
          detecting={cli.detecting}
          apis={form.apis}
          onGoApis={() => onSection('apis')}
          onAddApi={(a) => setPart('apis')((l) => [...l, a])}
        />
      )}

      {cur.id === 'plugins' && <PluginsSection />}
      {inPlugin && <PluginParamsSection section={cur.id} />}
      {mcpPage(cur.id) && <McpSection section={cur.id} onSection={onSection} />}
      {cur.id === 'data' && <DataSection />}
      {cur.id === 'usage' && (
        <UsageSection pricingModel={form.usagePricingModel} onPricingModel={setPart('usagePricingModel')} />
      )}
      {cur.id === 'deploy' && <DeploySection />}
      {cur.id === 'mounts' && <MountsSection onSection={onSection} />}
      {cur.id === 'knowledge' && (
        <KnowledgeSettingsSection
          tab={ctx.section === 'experience' ? 'experience' : 'lessons'}
          onTab={(x) => onSection(x === 'experience' ? 'experience' : 'knowledge')}
          clis={cli.ordered}
          drafts={cli.drafts}
          isReady={cli.isReady}
        />
      )}
      {cur.id === 'update' && (
        <UpdateSection autoCheck={form.autoCheckUpdates} onAutoCheckChange={setPart('autoCheckUpdates')} />
      )}

      {cur.id === 'categories' && <ProjectCategoryList />}
      {cur.id === 'categories' && <TagsSection />}
    </Suspense>
  )
}

/** 设置弹窗，参考 Claude 的设置：左边分类，右边一行一项，改动自动保存 */
export function SettingsDialog({
  open,
  section,
  seq,
  onOpenChange,
}: {
  open: boolean
  section?: string
  /** 每要求跳一次加一：设置里的按钮跳去别的分类时，要的可能和上次是同一个 */
  seq?: number
  onOpenChange: (open: boolean) => void
}) {
  const { settings } = useData()
  const [cur, setCur] = useState(section ?? 'general')
  useEffect(() => {
    if (open) setCur(section ?? 'general')
  }, [open, section, seq])
  return (
    // 点设置外面的空白处不关闭（Modal 默认），避免改到一半误关；用右上角的关闭按钮或 Esc 关闭。
    // 标题栏、左栏都由 SettingsBody 自己画，所以用 bare 外壳
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t('设置')}
      bare
      size="xl"
      className="h-[min(840px,calc(100dvh-3.75rem))] max-w-[1200px]"
      // 搜索框里有字时 Esc 先清空搜索（框自己处理），不关掉整个设置
      onEscapeKeyDown={(e) => {
        const el = e.target
        if (el instanceof HTMLInputElement && el.hasAttribute('data-settings-search') && el.value) e.preventDefault()
      }}
    >
      {/* data-settings-dialog：index.css 按它换设置里的细滚动条 */}
      <div data-settings-dialog className="h-full min-h-0">
        {settings && <SettingsBody initial={settings} section={cur} onSection={setCur} />}
      </div>
    </Modal>
  )
}
