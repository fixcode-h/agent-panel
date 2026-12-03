import { t } from '@shared/i18n'
import { CauseChain, type CauseChainStep } from '@/components/ui/cause-chain'

/** 设置 → 组件里「因果链」的示例（诊断报告根因卡片上那一段）；内容是示例 */
export function CauseChainSpecimen() {
  const steps: CauseChainStep[] = [
    { label: t('触发'), text: '删除购物车里最后一件商品', tone: 'neutral' },
    { label: t('中间'), text: '剩余件数算出来是 0', sub: 'store.ts · left = 0', tone: 'warning' },
    { label: t('出错点'), text: '剩 0 件时提前返回，没派发变更事件', sub: 'store.ts:52', tone: 'danger' },
    { label: t('现象'), text: '角标停在 1，刷新后才归零', tone: 'accent' },
  ]
  return <CauseChain className="w-full max-w-xl" steps={steps} />
}
