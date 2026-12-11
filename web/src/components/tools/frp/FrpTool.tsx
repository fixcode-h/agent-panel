import { t } from '@shared/i18n'
import { UnsavedBar } from '@/components/ui/unsaved-bar'
import { FrpAliyunCard } from './FrpAliyunCard'
import { FrpCheckCard } from './FrpCheckCard'
import { FrpParamsCard } from './FrpParamsCard'
import { FrpServerCard } from './FrpServerCard'
import { FrpStatusCard } from './FrpStatusCard'
import { useFrp } from './use-frp'

/**
 * 小工具「远程桌面（frp）」：经自己的云服务器（默认阿里云）把这台电脑的远程桌面转出去，
 * 别的电脑用「远程桌面连接」连云服务器的公网端口。设计见 designs/frp远程桌面小工具-设计稿.md、ADR 0102。
 * 不恢复面板的外网访问（ADR 0058 已作废）：只转用户配的端口。
 */
export function FrpTool() {
  const page = useFrp()
  if (page.error)
    return <p className="px-4 py-6 text-body text-warning md:px-8">{t('读取失败：{error}', { error: page.error })}</p>
  if (!page.data || !page.draft) return <p className="px-4 py-6 text-body text-subtle md:px-8">{t('读取中…')}</p>
  return (
    <div className="flex max-w-[860px] flex-col gap-6 px-4 pt-6 pb-10 md:px-8 md:pt-7" data-frp-tool>
      <FrpStatusCard page={page} />
      <FrpServerCard page={page} />
      <FrpAliyunCard page={page} />
      <FrpParamsCard page={page} />
      <FrpCheckCard page={page} />
      {page.dirty && (
        <UnsavedBar
          text={t('有未保存的修改：保存后，参数要「同步参数」才到服务器，映射重连后生效')}
          onReset={page.reset}
          onSave={() => void page.saveNow()}
          busy={page.busy === 'save'}
        />
      )}
    </div>
  )
}
