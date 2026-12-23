import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
import { Switch } from '@/components/ui/switch'
import { UnsavedBar } from '@/components/ui/unsaved-bar'
import { ToolFrame } from '../frame/ToolFrame'
import { FrpAliyunSection } from './FrpAliyunSection'
import { FrpChain } from './FrpChain'
import { FrpCheckSection, FrpPackagesSection } from './FrpCheckSection'
import { FrpLogsSection } from './FrpLogsSection'
import { FrpNotices } from './FrpNotices'
import { FrpMappingsSection, FrpParamsSection } from './FrpParamsSection'
import { FrpServerSection } from './FrpServerSection'
import { FrpsFactsSection } from './FrpsFactsSection'
import { linkPill } from './frps-view'
import { useFrpChecks } from './use-frp-checks'
import { useFrp, type FrpPage } from './use-frp'
import { useFrps } from './use-frps'

/**
 * 小工具「远程桌面（frp）」：经自己的云服务器（默认阿里云）把这台电脑的远程桌面转出去，
 * 别的电脑用「远程桌面连接」连云服务器的公网端口。设计见 designs/frp远程桌面小工具-设计稿.md、ADR 0102。
 * 不恢复面板的外网访问（ADR 0058 已作废）：只转用户配的端口。
 *
 * 版式（用户 2026-12-22：铺满整个屏幕）：最上面整宽一条链路，状态和操作都在上面；有问题时下面多一条提醒；
 * 再往下三栏铺满：云服务器和安全组、映射和参数、检查和日志。窄了先收成两栏，再收成一栏，整页往下滚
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
  return <Loaded page={page} data={page.data} draft={page.draft} />
}

function Loaded({
  page,
  data,
  draft,
}: {
  page: FrpPage
  data: NonNullable<FrpPage['data']>
  draft: NonNullable<FrpPage['draft']>
}) {
  const frps = useFrps(page)
  const checks = useFrpChecks(page)
  const p = linkPill(data.frpc.state)
  return (
    <ToolFrame
      className="md:overflow-y-auto"
      notice={data.configNotice}
      status={
        <StatusPill tone={p.tone} spin={data.frpc.state === 'starting'}>
          {p.label}
        </StatusPill>
      }
      actions={
        // 整块不用 label：label 里点空白处也会切换开关，容易误点
        <span className="flex items-center gap-2" title={t('不做开机自启：frpc 跟着面板走，面板退出就停')}>
          <span className="text-footnote text-muted">{t('面板打开时自动连接')}</span>
          <Switch
            checked={draft.autoConnect}
            aria-label={t('面板打开时自动连接')}
            onCheckedChange={(v) => page.patch((c) => ({ ...c, autoConnect: v }))}
          />
        </span>
      }
    >
      <div className="contents" data-frp-tool>
        <FrpChain page={page} frps={frps} checks={checks} />
        <FrpNotices page={page} frps={frps} />
        {/* 三栏放得下（≥ 1280px）才固定高度、各栏自己滚；窗口矮时至少留 440px，不够整页滚。
            放不下时跟着内容往下长，由外面整页滚，不出现两层滚动条 */}
        <SplitPanes
          id="tools-frp-checks"
          at="xl"
          size="30%"
          min={320}
          mainMin={760}
          className="flex-none @7xl:min-h-[440px] @7xl:flex-1"
          pane={
            <>
              <FrpCheckSection page={page} checks={checks} />
              <FrpLogsSection data={data} />
            </>
          }
        >
          <SplitPanes
            id="tools-frp-server"
            at="md"
            side="left"
            size="46%"
            min={340}
            mainMin={340}
            pane={
              <>
                <FrpServerSection page={page} />
                <FrpsFactsSection page={page} frps={frps} />
                {draft.provider === 'aliyun' && <FrpAliyunSection page={page} />}
              </>
            }
          >
            <FrpMappingsSection page={page} />
            <FrpParamsSection page={page} />
            <FrpPackagesSection page={page} />
          </SplitPanes>
        </SplitPanes>
        {page.dirty && (
          <div className="sticky bottom-0 z-10 p-3 md:border-t">
            <UnsavedBar
              text={t('有未保存的修改：保存后，参数要「同步参数」才到服务器，映射重连后生效')}
              onReset={page.reset}
              onSave={() => void page.saveNow()}
              busy={page.busy === 'save'}
            />
          </div>
        )}
      </div>
    </ToolFrame>
  )
}
