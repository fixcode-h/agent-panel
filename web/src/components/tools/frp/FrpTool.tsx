import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { UnsavedBar } from '@/components/ui/unsaved-bar'
import { ToolFrame } from '../frame/ToolFrame'
import { FrpAliyunCard } from './FrpAliyunCard'
import { FrpCheckCard } from './FrpCheckCard'
import { FrpParamsCard } from './FrpParamsCard'
import { FrpServerCard } from './FrpServerCard'
import { FrpStatusCard } from './FrpStatusCard'
import { FrpsCard } from './FrpsCard'
import { useFrp } from './use-frp'

/**
 * 小工具「远程桌面（frp）」：经自己的云服务器（默认阿里云）把这台电脑的远程桌面转出去，
 * 别的电脑用「远程桌面连接」连云服务器的公网端口。设计见 designs/frp远程桌面小工具-设计稿.md、ADR 0102。
 * 不恢复面板的外网访问（ADR 0058 已作废）：只转用户配的端口。
 */
export function FrpTool() {
  const page = useFrp()
  if (page.error || !page.data || !page.draft)
    return (
      <ToolFrame>
        <p className={cn('px-4 py-6 text-body md:px-5', page.error ? 'text-warning' : 'text-subtle')}>
          {page.error ? t('读取失败：{error}', { error: page.error }) : t('读取中…')}
        </p>
      </ToolFrame>
    )
  return (
    <ToolFrame>
      <div
        className="@container flex min-h-0 flex-1 flex-col gap-6 px-4 pt-5 pb-10 md:overflow-y-auto md:px-5"
        data-frp-tool
      >
        {/* 宽屏两栏（用户 2026-12-11：页面很宽却只用了一窄条），按内容区宽度（容器查询，≥ 1024px）而不是窗口宽度切：左边本机这头（frpc、映射、检查），
          右边服务器那头（frps、连接、安全组）；各自一列往下排，不按行对齐，免得短卡片下面留空 */}
        <div className="grid items-start gap-6 @5xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            <FrpStatusCard page={page} />
            <FrpParamsCard page={page} />
            <FrpCheckCard page={page} />
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <FrpsCard page={page} />
            <FrpServerCard page={page} />
            {page.draft.provider === 'aliyun' && <FrpAliyunCard page={page} />}
          </div>
        </div>
        {page.dirty && (
          <UnsavedBar
            text={t('有未保存的修改：保存后，参数要「同步参数」才到服务器，映射重连后生效')}
            onReset={page.reset}
            onSave={() => void page.saveNow()}
            busy={page.busy === 'save'}
          />
        )}
      </div>
    </ToolFrame>
  )
}
