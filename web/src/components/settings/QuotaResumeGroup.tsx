import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { isProviderRef } from '@shared/providers/ref'
import { QuotaResumeSettings, fallbackKey, type QuotaFallback } from '@shared/quota-resume'
import { useData } from '@/lib/data'
import { useModelName } from '@/lib/model-name'
import { toast } from '@/lib/toast'
import { IconButton } from '@/components/ui/icon-button'
import { ModelPicker, RunNote, useModelText } from '@/components/ui/model-picker'
import { Switch } from '@/components/ui/switch'
import { Group, Row } from './parts'

/** 备用顺序最多几项，和 shared/quota-resume.ts 的 order 一致 */
const ORDER_MAX = 12

/**
 * 设置 →「模型」里的「额度用完或连不上」一组（规则在 shared/quota-resume.ts）：
 * 到点自动继续、按备用顺序换一家，两项都默认关。自己保存 settings.quotaResume，只提交改的这几项
 */
export function QuotaResumeGroup() {
  const { settings, patchSettings } = useData()
  const cfg = QuotaResumeSettings.parse(settings?.quotaResume ?? {})
  const save = async (patch: Partial<QuotaResumeSettings>) => {
    try {
      await patchSettings({ quotaResume: patch })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const { order } = cfg
  const add = (model: string) => {
    if (order.some((f) => f.model === model)) return void toast.info(t('已经在备用顺序里了'))
    // 加第一家就是要用它：顺手打开，不然加了却不生效，断网时才发现
    void save({ order: [...order, { cli: '', model }], ...(!order.length && { fallback: true }) })
  }
  return (
    <Group title={t('额度用完或连不上')}>
      <Row
        title={t('到点自动继续')}
        desc={t('知道什么时候恢复时，到点接着做')}
        hint={t(
          '这一轮因为额度用完或被限流失败时，面板从报错和 Agent 报的额度窗口里读恢复时间，对话停在「等额度恢复」，到点自动继续（和点「继续执行」一样）。被限流又读不到时间时 5 分钟后再试；额度用完又读不到时间（多半要充值）就不等。每次都在对话里写一行；同一条要求之后最多自动接 6 次。默认关：继续会花钱。',
        )}
      >
        <Switch
          aria-label={t('额度用完或限流后到点自动继续')}
          checked={cfg.waitReset}
          onCheckedChange={(v) => void save({ waitReset: v })}
        />
      </Row>
      <Row
        title={t('换备用')}
        desc={order.length ? t('按下面的顺序换一家接着做') : t('加一家备用，断网或接口出错时自动换过去')}
        hint={t(
          '额度用完、被限流、断网、接口报 5xx、一直没响应时（Agent 和面板自己的重试都用完之后），按顺序换成第一个能用的马上接着做，工作流从失败的节点接着跑。连不上时跳过同一家的别的模型；密钥无效、模型名不对、到了全局花费上限不换。换过去以后这个对话一直用备用，直到你自己换模型或点「换回去」；角色和三档不会改。每次都在对话里写一行；同一条要求之后最多自动接 6 次。默认关：继续会花钱。',
        )}
      >
        <Switch
          aria-label={t('额度用完或连不上时换备用')}
          checked={cfg.fallback && order.length > 0}
          disabled={!order.length}
          onCheckedChange={(v) => void save({ fallback: v })}
        />
      </Row>
      <Row stack indent title={t('备用顺序')} desc={order.length ? t('排在前面的先用') : undefined}>
        <div className="flex flex-col gap-2">
          {order.length > 0 && (
            <div className="flex flex-col">
              {order.map((f, i) => (
                <FallbackRow
                  key={fallbackKey(f)}
                  item={f}
                  at={i}
                  last={i === order.length - 1}
                  onMove={(d) => {
                    const next = [...order]
                    ;[next[i], next[i + d]] = [next[i + d], next[i]]
                    void save({ order: next })
                  }}
                  onRemove={() => void save({ order: order.filter((_, j) => j !== i) })}
                />
              ))}
            </div>
          )}
          <ModelPicker
            size="sm"
            className="w-full sm:w-72"
            aria-label={t('加一家备用')}
            placeholder={t('加一家备用')}
            value=""
            disabled={order.length >= ORDER_MAX}
            onChange={add}
          />
        </div>
      </Row>
    </Group>
  )
}

function FallbackRow({
  item,
  at,
  last,
  onMove,
  onRemove,
}: {
  item: QuotaFallback
  at: number
  last: boolean
  onMove: (d: number) => void
  onRemove: () => void
}) {
  const modelText = useModelText()
  const modelName = useModelName()
  // 以前加的只有 Agent 和模型名，按那个 Agent 自己的设置跑：照样写清是谁、哪个模型
  const text = isProviderRef(item.model)
    ? modelText(item.model, item.cli)
    : [getCli(item.cli)?.name ?? item.cli, item.model ? modelName(item.model, item.cli) : t('默认模型')].join(' · ')
  return (
    <div className="flex items-start gap-2 py-1">
      <span className="w-5 shrink-0 text-right text-caption leading-6 text-subtle tabular-nums">{at + 1}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body leading-6" title={text}>
          {text}
        </span>
        <RunNote cli={item.cli} model={item.model} />
      </div>
      <IconButton icon={ArrowUp} label={t('上移')} size="xs" disabled={!at} onClick={() => onMove(-1)} />
      <IconButton icon={ArrowDown} label={t('下移')} size="xs" disabled={last} onClick={() => onMove(1)} />
      <IconButton icon={Trash2} label={t('删除')} size="xs" onClick={onRemove} />
    </div>
  )
}
