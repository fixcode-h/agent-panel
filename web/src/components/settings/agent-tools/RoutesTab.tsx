import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toolGatewayContract as G, type CapabilityView } from '@shared/api-contract/tool-gateway'
import { getCli } from '@shared/clis'
import { call } from '@/lib/api/call'
import { useData } from '@/lib/data'
import { Badge, StatusDot } from '@/components/ui/badge'
import { Select } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Group, Row } from '../parts'
import { ExposureGroup } from './ExposureGroup'
import { FindCategoriesGroup } from './FindCategoriesGroup'

const STATE_LOOK: Record<
  CapabilityView['routes'][number]['state'],
  { tone: 'success' | 'warning' | 'muted'; label: () => string }
> = {
  ready: { tone: 'success', label: () => t('已就绪') },
  starting: { tone: 'warning', label: () => t('准备中') },
  down: { tone: 'muted', label: () => t('用不了') },
}

const PARALLEL_LABEL: Record<string, () => string> = {
  yes: () => t('支持'),
  no: () => t('不支持'),
  unknown: () => t('没实测'),
}

/**
 * 「工具路由」页签：记不记工具调用、查找和校验各有哪几条路现在能不能用、查找按类型怎么分流，
 * 以及各 CLI 能做到哪一步（一条回复发几个调用、能不能只挂面板的 MCP）
 */
export function RoutesTab() {
  const { projects, clis } = useData()
  const [enabled, setEnabled] = useState<boolean>()
  const [caps, setCaps] = useState<CapabilityView[]>()
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [error, setError] = useState('')
  useEffect(() => {
    call(G.settings)
      .then((r) => setEnabled(r.enabled))
      .catch((e: Error) => setError(e.message))
  }, [])
  useEffect(() => {
    setCaps(undefined)
    call(G.capabilities, { query: { projectId } })
      .then(setCaps)
      .catch((e: Error) => setError(e.message))
  }, [projectId])
  // 先跟着点击变，存不上再变回去
  const toggle = (on: boolean) => {
    setEnabled(on)
    call(G.setSettings, { body: { enabled: on } }).catch((e: Error) => {
      setEnabled(!on)
      setError(e.message)
    })
  }
  return (
    <div className="flex flex-col">
      <p className="rounded-lg bg-sel/60 px-4 py-3 text-body text-muted">
        {t('Agent 的工具调用都先过面板：照常执行，面板只记下来。查找有几条路可走时，按下面的顺序挑现在能用的。')}
      </p>
      {error && <p className="pt-2 text-body text-danger">{error}</p>}
      <Group title={t('网关')}>
        <Row
          title={t('记录工具调用')}
          desc={t('每次调用都记进「调用记录」，改完对得上的文件后面板自己跑校验；关掉后两样都没有')}
        >
          <Switch checked={enabled ?? true} onCheckedChange={toggle} aria-label={t('记录工具调用')} />
        </Row>
        <Row title={t('看哪个项目的路')} desc={t('查找的几条路按项目接的服务和插件算')}>
          <Select
            aria-label={t('项目')}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            options={[{ value: '', label: t('不选项目') }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          />
        </Row>
      </Group>
      {(caps ?? []).map((c) => (
        <Group key={c.id} title={`${c.label} · ${c.id}`}>
          <div className="flex flex-col gap-2 py-3.5">
            <span className="text-body text-muted">{c.summary}</span>
            <span className="text-footnote text-subtle">{t('最近的调用里归它 {n} 次', { n: c.calls })}</span>
          </div>
          {c.routes.map((r, i) => (
            <div key={r.id} className="flex items-center gap-3 border-t py-2.5 text-body">
              <span className="w-5 text-right font-mono text-footnote text-subtle">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate" title={r.label}>
                {r.label}
              </span>
              <span className="shrink-0" title={r.why}>
                <StatusDot tone={STATE_LOOK[r.state].tone} label={r.why ?? STATE_LOOK[r.state].label()} compact />
              </span>
            </div>
          ))}
          {!c.routes.length && (
            <div className="border-t py-2.5 text-footnote text-subtle">{t('选一个项目看这个能力的几条路')}</div>
          )}
        </Group>
      ))}
      <FindCategoriesGroup />
      <Group title={t('各 CLI 能做到哪一步')}>
        {clis.map((c) => {
          const def = getCli(c.id)
          return (
            <Row
              key={c.id}
              title={c.name}
              desc={t('一条回复里发几个工具调用：{v}', { v: PARALLEL_LABEL[def?.parallelTools ?? 'unknown']() })}
            >
              <span className="flex justify-end" data-mcp-only={c.id}>
                <Badge tone={def?.takeover?.mcpOnlyPanel ? 'success' : 'neutral'}>
                  {t('只用面板的 MCP')}
                  {!def?.takeover?.mcpOnlyPanel && <span className="text-subtle"> · {t('否')}</span>}
                </Badge>
              </span>
            </Row>
          )
        })}
      </Group>
      <ExposureGroup projectId={projectId} />
    </div>
  )
}
