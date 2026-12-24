import { useState } from 'react'
import { Copy, Download, Lock, Package, RefreshCw } from 'lucide-react'
import type { BundledSkill } from '@shared/library'
import { skillItemId } from '@shared/mounts/items'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { copyText } from '@/lib/copy-text'
import { useOpenMounts } from '@/lib/mounts/open'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Badge } from '@/components/ui/badge'
import { DetailEmpty, DetailHeader } from '@/components/layout/Detail'
import { categoryLabel } from '@/components/library/BundledSkills'
import { SkillBrowser } from '@/components/library/SkillBrowser'
import { SkillActivation } from '@/components/library/SkillActivation'
import { AgentInstallRow } from '@/components/library/agent-install/AgentInstallRow'
import { InstallToAgentDialog } from '@/components/library/agent-install/InstallToAgentDialog'
import { PortabilityBadge, PortabilityNote } from '@/components/library/agent-install/portability'
import { useAgentSkill } from '@/components/library/agent-install/use-agent-skill'

/** 服务端没给 dir 时（旧接口）的说法：安装目录里随包内容的技能目录 */
const STORE_DIR = 'resources/skills'

/**
 * 自带 Skill 的详情页：名称、分类、说明、和面板的关联度、装到了哪些 Agent、文件结构和文件内容。
 * 面板目录里的那份自动装、总是最新（用户定 2026-12-06，ADR 0100），这里不再有「安装 / 更新」；
 * 主按钮是「安装到 Agent…」：复制一份到某个 Agent 自己的目录，给面板外直接用 CLI 时读。
 * 内容只读——它是随面板版本发布的那一份（仓库 skills/），改了会被下次同步换掉（改过的进回收站）
 */
export function BundledDetail({
  item,
  onChanged,
}: {
  item: BundledSkill
  /** 生效方式改了、装到 Agent 变了：重读列表（行尾的颜色点跟着变） */
  onChanged: () => void
}) {
  const project = item.activation === 'project'
  const agents = useAgentSkill(item.name)
  const [installing, setInstalling] = useState(false)
  const openMounts = useOpenMounts()
  const level = item.portability?.level ?? agents.info?.portability.level
  const refresh = () => {
    void agents.reload()
    onChanged()
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col md:h-full md:overflow-hidden">
      <DetailHeader
        compact
        quietSave
        leading={
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text">
            <Package className="h-5 w-5" />
          </span>
        }
        title={item.name}
        meta={
          <>
            <Badge className="text-caption">{item.plugin ? t('插件') : t('自带 Skill')}</Badge>
            <PortabilityBadge info={item.portability ?? agents.info?.portability} />
          </>
        }
        subtitle={item.description || t('没有说明')}
        save={{ status: 'idle', error: '' }}
        actions={
          <Button
            size="sm"
            // 离不开工具的不能单独装出去：按钮降成次要
            variant={level === 'needs-tools' ? 'secondary' : 'primary'}
            onClick={() => setInstalling(true)}
          >
            <Download className="h-4 w-4" />
            {t('安装到 Agent…')}
          </Button>
        }
      />

      {/* 一行事实：分类、面板里那份在哪、自动更新。剩下的高度全给文件浏览区 */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-2.5 text-footnote md:px-8">
        <Fact label={t('分类')}>{categoryLabel(item.category)}</Fact>
        {!project && (
          <Fact label={t('面板里')}>
            <span className="font-mono">{item.dir ?? `${STORE_DIR}/${item.name}`}</span>
            <IconButton
              icon={Copy}
              size="2xs"
              label={t('复制路径')}
              onClick={() => void copyText(item.dir ?? `${STORE_DIR}/${item.name}`, { done: t('已复制') })}
            />
          </Fact>
        )}
        {!project && (
          <span className="flex items-center gap-1.5 text-subtle">
            <RefreshCw className="h-3 w-3 shrink-0 text-success" />
            {t('随面板版本更新')}
          </span>
        )}
        <span className="flex items-center gap-1.5 text-subtle">
          <Lock className="h-3 w-3 shrink-0" />
          {t('随面板版本提供，只读；要改请复制一份到自己的技能目录')}
        </span>
      </div>
      <div className="flex flex-col gap-2.5 px-4 pb-3 md:px-8">
        <SkillActivation bundled name={item.name} value={item.activation} onChanged={onChanged} />
        <AgentInstallRow skill={item.name} info={agents.info} onChanged={refresh} />
        {agents.info && agents.info.portability.level !== 'standalone' && (
          <PortabilityNote info={agents.info.portability} onMount={() => openMounts(skillItemId(item.name))} />
        )}
      </div>
      <SkillBrowser
        entries={item.tree?.entries ?? []}
        truncated={item.tree?.truncated}
        read={(path) => api.bundledEntry(item.name, path)}
        resetKey={item.name}
      />
      {installing && <InstallToAgentDialog skill={item.name} onClose={() => setInstalling(false)} onDone={refresh} />}
    </main>
  )
}

/** 信息行里的一项：灰色的名、正常色的值 */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 text-subtle">{label}</span>
      <span className="flex min-w-0 items-center gap-1 text-muted">{children}</span>
    </span>
  )
}

/** 没选中任何自带技能时的空态：告诉用户在左边点一项 */
export function BundledEmpty() {
  return (
    <DetailEmpty icon={<Package className="h-6 w-6" />} title={t('自带 Skill')}>
      <p>{t('在左边选一个技能，看它带哪些文件、能不能装到 Agent。')}</p>
    </DetailEmpty>
  )
}
