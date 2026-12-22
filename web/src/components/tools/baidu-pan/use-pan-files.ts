import { useRef, useState } from 'react'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'

export interface PanCrumb {
  name: string
  /** 空 = 第一层 */
  path: string
}

export interface PanListing {
  crumbs: PanCrumb[]
  items: PanFile[]
  page: number
  more: boolean
  /** 这份列表是哪个分享的：地址栏改了还没打开时，下载仍按读出来的这个分享走 */
  link: string
  pwd: string
}

/**
 * 网盘或一个分享里的浏览状态：在哪一层、有哪些文件、勾了哪些。
 * 「我的网盘」「分享链接」各用一份，放在最外层，来回切换时位置和勾选都还在
 */
export function usePanFiles(from: 'share' | 'drive', rootName: string) {
  const [list, setList] = useState<PanListing | null>(null)
  /** 正在进的那一层：先把面包屑换过去、显示骨架，读不到再退回来 */
  const [going, setGoing] = useState<PanCrumb[] | null>(null)
  const [loading, setLoading] = useState(false)
  /** 一层都没读出来时的原因，画在页面中间；已经有列表时只弹提示 */
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<PanFile[]>([])
  const seq = useRef(0) // 只认最后一次读取：连点两个文件夹时，先发的后回来不能盖掉

  const read = async (crumbs: PanCrumb[], src: { link: string; pwd: string }, prev?: PanListing) => {
    const my = ++seq.current
    setLoading(true)
    setError('')
    const dir = crumbs[crumbs.length - 1]!.path || undefined
    const page = prev ? prev.page + 1 : 1
    try {
      const r =
        from === 'share'
          ? await call(C.panShare, { body: { link: src.link, pwd: src.pwd || undefined, dir, page } })
          : await call(C.panDrive, { body: { dir } })
      if (my !== seq.current) return
      setList({ crumbs, items: prev ? [...prev.items, ...r.items] : r.items, page, more: r.hasMore, ...src })
    } catch (e) {
      if (my !== seq.current) return
      if (list && list.link === src.link) toast.error((e as Error).message)
      else setError((e as Error).message)
    } finally {
      if (my === seq.current) {
        setLoading(false)
        setGoing(null)
      }
    }
  }
  const src = () => ({ link: list?.link ?? '', pwd: list?.pwd ?? '' })

  return {
    from,
    crumbs: going ?? list?.crumbs ?? [{ name: rootName, path: '' }],
    list,
    /** 换了一层还没读出来 */
    entering: loading && (!!going || !list),
    loading,
    error,
    picked,
    setPicked,
    /** 从第一层打开；换了分享时原来的勾选作废 */
    open: (link = '', pwd = '') => {
      if (link !== list?.link) {
        setPicked([])
        setList(null)
      }
      setGoing([{ name: rootName, path: '' }])
      return read([{ name: rootName, path: '' }], { link, pwd })
    },
    enter: (crumbs: PanCrumb[]) => {
      setGoing(crumbs)
      return read(crumbs, src())
    },
    /** 重新读这一层，读的时候列表留着 */
    refresh: () => list && read(list.crumbs, src()),
    more: () => list && read(list.crumbs, src(), list),
  }
}

export type PanFiles = ReturnType<typeof usePanFiles>
