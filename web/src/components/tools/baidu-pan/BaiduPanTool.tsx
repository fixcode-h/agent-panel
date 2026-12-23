import { useEffect, useState } from 'react'
import { Gauge } from 'lucide-react'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { ToolFrame } from '../frame/ToolFrame'
import { PanConnect } from './PanConnect'
import { PanFilesView } from './PanFilesView'
import { PanLinkBar } from './PanLinkBar'
import { PanNav, type PanView } from './PanNav'
import { PanSpeedInfo } from './PanSpeedInfo'
import { PanTransfers } from './PanTransfers'
import { usePanLook } from './pan-look'
import { useBaiduPan } from './use-baidu-pan'
import { usePanFiles } from './use-pan-files'

/**
 * 小工具「百度网盘下载」：做成网盘客户端的样子（用户 2026-12-22 要的）。左边是「我的网盘 / 分享链接 / 传输列表」和账号，
 * 右边浏览文件、勾选、下载；经百度官方命令行 bdpan 先存到自己的网盘、再排队下到本机（ADR 0110）。
 * 没装好、没授权时外壳不变，文件区换成连接引导；传输列表一直能看
 */
export function BaiduPanTool() {
  const page = useBaiduPan()
  const { data } = page
  const [view, setView] = useState<PanView>('drive')
  const [look, setLook] = usePanLook()
  const [speed, setSpeed] = useState(false)
  /** 这次存到哪：空 = 本机「下载」文件夹；没改过就用上次的 */
  const [dir, setDir] = useState<string | null>(null)
  const drive = usePanFiles('drive', t('我的网盘'))
  const share = usePanFiles('share', t('分享的文件'))

  const usable = !!data && data.cli.installed && !data.cli.tooOld
  const ready = usable && data.account.state === 'in'
  // 登录上了、切回「我的网盘」时读一次：别的地方（转存、百度客户端）可能刚放了东西进来
  useEffect(() => {
    if (!ready || view !== 'drive') return
    if (drive.list) void drive.refresh()
    else void drive.open()
    // 只在这两个变化时读；drive 每次渲染都是新的，不放进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, view])

  if (!data)
    return (
      <ToolFrame>
        <p className={page.error ? 'p-8 text-body text-warning' : 'p-8 text-body text-subtle'}>
          {page.error ? t('读取失败：{error}', { error: page.error.message }) : t('读取中…')}
        </p>
      </ToolFrame>
    )
  const files = view === 'share' ? share : drive
  const saveTo = dir ?? data.settings.dir
  return (
    <ToolFrame
      notice={data.configNotice}
      actions={
        <Button variant="ghost" size="sm" onClick={() => setSpeed(true)}>
          <Gauge className="h-4 w-4" />
          {t('下载速度说明')}
        </Button>
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @3xl:flex-row" data-pan-tool>
        <PanNav page={page} view={view} onView={setView} />
        <section className="flex min-h-[520px] min-w-0 flex-1 flex-col md:min-h-0" data-pan-view={view}>
          {view === 'transfers' ? (
            <PanTransfers page={page} dir={saveTo} onDir={setDir} />
          ) : !ready && !(usable && data.account.state === 'checking') ? (
            <PanConnect page={page} />
          ) : (
            <>
              <PanLinkBar
                busy={share.loading}
                disabled={!ready}
                onOpen={(link, pwd) => {
                  setView('share')
                  void share.open(link, pwd)
                }}
              />
              <PanFilesView
                key={view}
                page={page}
                files={files}
                connecting={!ready}
                look={look}
                onLook={setLook}
                dir={saveTo}
                onDir={setDir}
                onTransfers={() => setView('transfers')}
              />
            </>
          )}
        </section>
      </div>
      <PanSpeedInfo open={speed} onOpenChange={setSpeed} />
    </ToolFrame>
  )
}
