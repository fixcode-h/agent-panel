import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { commandRulesContract as C } from '@shared/api-contract/command-rules'
import type { CommandPin, CommandRuleView } from '@shared/command-rules'
import { fmtDuration } from '@shared/duration'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'

type Where = 'auto' | CommandPin

const whereOptions = (): { id: Where; label: string }[] => [
  { id: 'auto', label: t('自动') },
  { id: 'panel', label: t('面板跑') },
  { id: 'fg', label: t('前台') },
]

/** 这条命令现在在哪跑、为什么（没固定时写面板学到的结论） */
function reason(r: CommandRuleView) {
  if (r.by === 'pin') return r.pin === 'panel' ? t('你定的：总是交给面板跑') : t('你定的：总是在前台跑')
  const last = r.lastMs ? t('最近一次 {d}', { d: fmtDuration(r.lastMs) }) : ''
  if (r.why === 'slow') return t('面板学到的：多数时候超过一分钟，交给面板跑（{last}）', { last })
  if (r.why === 'noisy') return t('面板学到的：输出很长，交给面板跑（{last}）', { last })
  return t('跑得快、输出也不长：在前台跑（{last}）', { last })
}

/**
 * 项目设置 →「测试步骤」页的「命令在哪跑」（ADR 0103 第 3.4 节）：面板按前台实际跑的情况学到的规则列在这里，
 * 可以固定某条命令总是交给面板跑 / 总是前台，或删掉让它重新学。改了马上生效（不跟项目设置的「保存」走）：
 * 这是面板记的运行数据，不是项目配置
 */
export function CommandRulesCard({ projectId }: { projectId: string }) {
  const [rules, setRules] = useState<CommandRuleView[]>()
  const [draft, setDraft] = useState('')
  const [draftPin, setDraftPin] = useState<CommandPin>('panel')

  useEffect(() => {
    let off = false
    call(C.list, { params: { id: projectId } })
      .then((r) => !off && setRules(r.rules))
      .catch((e) => toast.error((e as Error).message))
    return () => {
      off = true
    }
  }, [projectId])

  const pin = async (key: string, where: Where) => {
    try {
      const r = await call(C.pin, { params: { id: projectId }, body: { key, pin: where === 'auto' ? '' : where } })
      setRules(r.rules)
      return true
    } catch (e) {
      toast.error((e as Error).message)
      return false
    }
  }
  const forget = async (key: string) => {
    try {
      setRules((await call(C.forget, { params: { id: projectId }, body: { key } })).rules)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const add = async () => {
    const key = draft.trim()
    if (key && (await pin(key, draftPin))) setDraft('')
  }

  return (
    <Card as="section" className="flex flex-col gap-3 px-3.5 py-3">
      <div className="flex flex-col gap-1">
        <h4 className="text-body font-medium">{t('命令在哪跑')}</h4>
        <p className="text-footnote leading-relaxed text-subtle">
          {t(
            '跑得久、输出长的命令交给面板跑：不撞命令超时，只把错误、警告和结尾交给 Agent，Agent 等到跑完再往下做。编译、装依赖、整套测试面板本来就认得；别的命令按它在这个项目里实际跑的情况学，结果列在这里。你定的优先。',
          )}
        </p>
      </div>
      {rules && !rules.length && (
        <p className="text-footnote text-muted">{t('还没有记录：Agent 在前台跑过命令后会出现在这里。')}</p>
      )}
      {!!rules?.length && (
        <ul className="flex flex-col divide-y divide-border">
          {rules.map((r) => (
            <li key={r.key} className="flex min-w-0 items-center gap-3 py-2">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-mono text-body" title={r.key}>
                  {r.key}
                </span>
                <span className="truncate text-caption text-subtle">{reason(r)}</span>
              </span>
              <Segmented
                size="sm"
                label={t('{key} 在哪跑', { key: r.key })}
                value={r.pin ?? 'auto'}
                onChange={(v) => void pin(r.key, v)}
                options={whereOptions()}
              />
              <IconButton
                icon={Trash2}
                size="sm"
                label={t('删掉这条，让面板重新学')}
                onClick={() => void forget(r.key)}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <Input
          size="sm"
          className="min-w-0 flex-1 font-mono"
          value={draft}
          placeholder={t('固定一条命令，例如 npm run build')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
        <Segmented
          size="sm"
          label={t('新规则在哪跑')}
          value={draftPin}
          onChange={setDraftPin}
          options={whereOptions().filter((o): o is { id: CommandPin; label: string } => o.id !== 'auto')}
        />
        <Button size="sm" variant="secondary" disabled={!draft.trim()} onClick={() => void add()}>
          {t('添加')}
        </Button>
      </div>
    </Card>
  )
}
