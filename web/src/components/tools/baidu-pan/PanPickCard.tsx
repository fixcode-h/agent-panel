import { useRef, useState } from 'react'
import { CloudDownload, FolderSearch, Moon, MonitorDown } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatBytes } from '@shared/memory'
import { parseShareInput, validPwd } from '@shared/tools/baidu-pan/link'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { pickedSize } from '@shared/tools/baidu-pan/select'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Spinner } from '@/components/ui/status-pill'
import { PanFileList, type PanCrumb } from './PanFileList'
import { PanHowFields, type PanHow } from './PanHowFields'
import type { PanPage } from './use-baidu-pan'

type From = 'share' | 'drive'
interface Listing {
  crumbs: PanCrumb[]
  items: PanFile[]
  page: number
  more: boolean
  /** 这份列表是哪个分享的：改了输入框还没重新读时，下载仍按读出来的这个分享走 */
  link: string
  pwd: string
}

/** 选要下什么、怎么下：贴分享链接看里面有什么，或从自己网盘的「我的应用数据/bdpan」里挑 */
export function PanPickCard({ page }: { page: PanPage }) {
  const { data, busy, run } = page
  const [from, setFrom] = useState<From>('share')
  const [link, setLink] = useState('')
  const [pwd, setPwd] = useState('')
  const [list, setList] = useState<Listing | null>(null)
  const [loading, setLoading] = useState(false)
  const [picked, setPicked] = useState<PanFile[]>([])
  const [how, setHow] = useState<PanHow>('now')
  const [dir, setDir] = useState(data?.settings.dir ?? '')
  const seq = useRef(0) // 只认最后一次读取：连点两个文件夹时，先发的后回来不能盖掉
  if (!data) return null

  const parsed = link.trim() ? parseShareInput(link) : null
  const linkError = parsed && 'error' in parsed ? parsed.error : ''
  const ok = !!parsed && !('error' in parsed)
  const foundPwd = ok ? parsed.pwd : ''

  const read = async (crumbs: PanCrumb[], src: { from: From; link: string; pwd: string }, prev?: Listing) => {
    const my = ++seq.current
    setLoading(true)
    const at = crumbs[crumbs.length - 1]!.path || undefined
    const n = prev ? prev.page + 1 : 1
    try {
      const r =
        src.from === 'share'
          ? await call(C.panShare, { body: { link: src.link, pwd: src.pwd || undefined, dir: at, page: n } })
          : await call(C.panDrive, { body: { dir: at } })
      if (my !== seq.current) return
      setList({
        crumbs,
        items: prev ? [...prev.items, ...r.items] : r.items,
        page: n,
        more: r.hasMore,
        link: src.link,
        pwd: src.pwd,
      })
    } catch (e) {
      if (my === seq.current) toast.error((e as Error).message)
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }

  const openShare = () => {
    if (!ok || loading) return
    setPicked([])
    setList(null)
    void read([{ name: t('分享的内容'), path: '' }], { from: 'share', link: parsed.url, pwd: pwd.trim() || parsed.pwd })
  }
  const switchTo = (v: From) => {
    setFrom(v)
    setPicked([])
    setList(null)
    seq.current++
    setLoading(false)
    if (v === 'drive') {
      if (how === 'client') setHow('now')
      void read([{ name: t('我的应用数据/bdpan'), path: '' }], { from: v, link: '', pwd: '' })
    }
  }

  const { size, partial } = pickedSize(picked)
  // 正好是第一层的全部：交给百度整个转存，不用一个个报文件编号
  const atRoot = list?.crumbs.length === 1
  const whole =
    !!list &&
    !!atRoot &&
    !list.more &&
    picked.length === list.items.length &&
    list.items.every((f) => picked.includes(f))

  const start = async () => {
    if (!list || !picked.length) return
    const o = await run('start', () =>
      call(C.panStart, {
        body: {
          ...(from === 'share' ? { link: list.link, pwd: list.pwd || undefined, all: whole } : {}),
          files: picked,
          via: how === 'client' ? 'client' : 'panel',
          when: how === 'night' ? 'night' : 'now',
          dir: dir.trim() || undefined,
        },
      }),
    )
    if (o) setPicked([])
  }

  return (
    <Card padding="lg" className="flex flex-col gap-5" data-pan-pick>
      <Segmented<From>
        label={t('从哪里下')}
        value={from}
        onChange={switchTo}
        options={[
          { id: 'share', label: t('分享链接') },
          { id: 'drive', label: t('我的网盘') },
        ]}
        className="w-fit"
      />
      {from === 'share' ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && openShare()}
              placeholder={t('贴分享链接，或把「链接: … 提取码: …」整段贴进来')}
              aria-label={t('分享链接')}
              spellCheck={false}
              className="min-w-[220px] flex-1"
            />
            <Input
              value={pwd}
              onChange={(e) => setPwd(e.target.value.trim().slice(0, 4))}
              onKeyDown={(e) => e.key === 'Enter' && openShare()}
              placeholder={foundPwd || t('提取码')}
              aria-label={t('提取码')}
              spellCheck={false}
              className="w-24 flex-none font-mono"
            />
            <Button disabled={!ok || !validPwd(pwd) || loading} onClick={openShare}>
              {loading ? <Spinner /> : <FolderSearch className="h-4 w-4" />}
              {t('看看有什么')}
            </Button>
          </div>
          <span className={linkError ? 'text-caption text-warning' : 'text-caption text-subtle'}>
            {linkError ||
              (foundPwd && !pwd ? t('提取码认出来了：{pwd}', { pwd: foundPwd }) : t('只看内容，不会马上转存'))}
          </span>
        </div>
      ) : (
        <p className="text-caption text-subtle">
          {t('百度只开放「我的应用数据/bdpan」这个文件夹。别处的文件，先在百度网盘里移进来或复制进来，再到这里下。')}
        </p>
      )}

      {(list || loading) && (
        <PanFileList
          crumbs={list?.crumbs ?? [{ name: from === 'share' ? t('分享的内容') : t('我的应用数据/bdpan'), path: '' }]}
          items={list?.items ?? []}
          more={!!list?.more}
          loading={loading}
          picked={picked}
          onPicked={setPicked}
          onOpen={(crumbs) => list && void read(crumbs, { from, link: list.link, pwd: list.pwd })}
          onMore={() => list && void read(list.crumbs, { from, link: list.link, pwd: list.pwd }, list)}
        />
      )}

      {list && (
        <>
          <PanHowFields page={page} how={how} onHow={setHow} share={from === 'share'} dir={dir} onDir={setDir} />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <span className="text-body text-muted tabular-nums" data-pan-picked>
              {!picked.length
                ? t('还没选')
                : partial
                  ? size
                    ? t('已选 {n} 项，{size} 加文件夹', { n: picked.length, size: formatBytes(size) })
                    : t('已选 {n} 项', { n: picked.length })
                  : t('已选 {n} 项，共 {size}', { n: picked.length, size: formatBytes(size) })}
            </span>
            <Button disabled={!picked.length || !!busy} onClick={() => void start()}>
              {how === 'now' && <CloudDownload className="h-4 w-4" />}
              {how === 'night' && <Moon className="h-4 w-4" />}
              {how === 'client' && <MonitorDown className="h-4 w-4" />}
              {how === 'now' ? t('下载') : how === 'night' ? t('排到夜里下') : t('存到我的网盘')}
            </Button>
          </div>
        </>
      )}
    </Card>
  )
}
