import { ChevronRight } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Settings } from '@shared/schema'
import type { useModelCatalog } from '@/lib/model-catalog'
import { Switch } from '@/components/ui/switch'
import { ModelCatalogBrowser, ModelDiscover } from '../ModelCatalogList'
import { Group, ReadValue, Row } from '../parts'

/** 设置 →「模型」最下面的模型目录：平时用不到，默认收起；设置搜索跳到里面的项时会自己展开（section-nav 的 revealSetting） */
export function CatalogGroup({
  value,
  onChange,
  catalog,
}: {
  value: Settings['modelCatalog']
  onChange: (v: Settings['modelCatalog']) => void
  /** 模型目录在打开设置时就开始读（设置页里调 useModelCatalog），这里只显示 */
  catalog: ReturnType<typeof useModelCatalog>
}) {
  return (
    <Group title={t('模型目录')}>
      <details className="settings-advanced group/cat">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 py-3 text-body text-subtle transition-colors select-none hover:text-fg [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/cat:rotate-90" />
          {t('AI 补全、检查新模型、单价 · 共 {n} 个模型', { n: catalog?.entries.length ?? 0 })}
        </summary>
        <Row
          title={t('AI 补全模型信息')}
          desc={t('目录里没有的模型联网查')}
          hint={t(
            '模型目录里没有的模型，可以在三档模型旁边点「AI 补全」，用默认 Agent 联网查上下文窗口、最大输出、默认和可选的思考强度。',
          )}
        >
          <Switch
            aria-label={t('未知模型用 AI 补全')}
            checked={value.aiLookup}
            onCheckedChange={(v) => onChange({ ...value, aiLookup: v })}
          />
        </Row>
        <Row
          title={t('全部模型')}
          desc={t('共 {n} 个 · 内置目录核对于 {date}', {
            n: catalog?.entries.length ?? 0,
            date: catalog?.builtinUpdated || '-',
          })}
          hint={t(
            '内置目录随面板发布，按各厂商官方文档核对；标「补充」的是 AI 补全或联网检查后加入的，写在补充目录里，同名时覆盖内置的。三档模型的上下文、最大输出和思考强度按这里自动填。',
          )}
          stack
        >
          <ModelCatalogBrowser catalog={catalog} />
        </Row>
        <Row
          title={t('检查新模型')}
          desc={t('联网查各厂商有没有新模型')}
          hint={t(
            '点了才联网：用默认 Agent 查各厂商的官方文档，列出目录里还没有的模型，勾选后写进补充目录。不会自动检查，也不会自动加入。',
          )}
          stack
        >
          <ModelDiscover />
        </Row>
        <Row
          title={t('补充目录')}
          desc={t('补充了 {n} 个模型', { n: catalog?.userKeys.length ?? 0 })}
          hint={t('AI 补全和联网检查加入的模型信息写在这个文件里，和内置目录合并使用。')}
        >
          <ReadValue mono>{catalog?.file || '~/.agent-panel/config/models.json'}</ReadValue>
        </Row>
      </details>
    </Group>
  )
}
