import type { Settings } from '@shared/schema'
import { t } from '@shared/i18n'
import { tiersOn } from '@shared/providers/tiers'
import { cliColor } from '@/lib/cli-style'
import { useLoggedIn } from '@/lib/models/choices'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { Group, Row } from '@/components/settings/parts'
import { TiersNote } from '@/components/settings/model/TiersNote'
import { CustomClis } from '@/components/settings/CustomClis'
import type { CliDrafts } from '@/components/settings/use-cli-drafts'

/**
 * 设置 →「Agent（CLI）」的第一页：没有供应商时默认用谁、每个 Agent 现在什么状态、怎么加别的 Agent。
 * 平时用哪个 Agent 由「模型」页的供应商决定，这里只管账号登录和点名用某个 Agent 的情况
 */
export function AgentHomeSection({
  cli,
  apis,
  tiers,
  onSection,
}: {
  cli: Pick<CliDrafts, 'ordered' | 'statusOf' | 'drafts' | 'defCli' | 'setDefCli'>
  apis: Settings['apis']
  tiers: Settings['tiers']
  onSection: (s: string) => void
}) {
  const { ordered, statusOf, drafts, defCli, setDefCli } = cli
  const logged = useLoggedIn()
  /** 停用、没装的写清楚，其余写走账号还是哪家 API */
  const stateOf = (id: string) => {
    const st = statusOf(id)
    if (st && !st.installed) return { text: t('未安装'), on: false }
    if (st && !st.enabled) return { text: t('已停用'), on: false }
    const d = drafts[id]
    if (d?.authMode === 'api') {
      const api = apis.find((a) => a.id === d.apiId)
      return { text: api ? t('点名用它时走 {api}', { api: api.name }) : t('还没选供应商'), on: !!api }
    }
    if (!logged) return { text: '', on: true }
    return logged.includes(id) ? { text: t('账号已登录'), on: true } : { text: t('账号没登录'), on: false }
  }
  return (
    <>
      <Group title={t('没有供应商时')}>
        <Row
          title={t('默认 Agent')}
          desc={
            tiersOn(tiers) ? (
              <TiersNote onGo={() => onSection('models')} className="text-subtle">
                {t('现在按「模型」页的三档走，换它不影响没点名 Agent 的角色和对话。')}
              </TiersNote>
            ) : (
              t('没设三档时，没点名 Agent 的角色和对话用它')
            )
          }
          hint={t(
            '「模型」页设了三档，就按三档选供应商和 Agent，这里不生效。没设三档时，角色和对话没指定 Agent 就用这里的，高、中、低档换成它自己的三档。',
          )}
        >
          <Select
            aria-label={t('默认 Agent')}
            value={defCli}
            onChange={(e) => setDefCli(e.target.value)}
            className="w-[240px]"
            // 停用或没安装的 CLI 不给选；当前的默认照常显示，并标出原因
            options={ordered
              .filter((c) => {
                const st = statusOf(c.id)
                return !st || (st.installed && st.enabled) || c.id === defCli
              })
              .map((c) => {
                const st = statusOf(c.id)
                const note = !st ? '' : !st.installed ? ` · ${t('未安装')}` : !st.enabled ? ` · ${t('已停用')}` : ''
                return { value: c.id, label: c.name + note }
              })}
          />
        </Row>
      </Group>
      <Group title={t('本机的 Agent')}>
        {ordered.map((c) => {
          const s = stateOf(c.id)
          return (
            <div key={c.id} className="flex items-center gap-3">
              <span className="h-4 w-4 shrink-0 rounded-[4px]" style={{ background: cliColor(c.id) }} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-prose font-medium">
                  {c.name}
                  {defCli === c.id && <Badge className="px-1.5 text-micro">{t('默认')}</Badge>}
                </span>
                <span className="flex items-center gap-1.5 truncate text-footnote text-subtle">
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', s.on ? 'bg-success' : 'bg-line-strong')} />
                  {[s.text, statusOf(c.id)?.version].filter(Boolean).join(' · ')}
                </span>
              </span>
              <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onSection(`cli:${c.id}`)}>
                {t('设置')}
              </Button>
            </div>
          )
        })}
      </Group>
      <CustomClis />
    </>
  )
}
