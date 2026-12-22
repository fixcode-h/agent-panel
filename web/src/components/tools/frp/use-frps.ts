import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpsAction } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import type { FrpPage } from './use-frp'

/** 自动查 frps 的结果多久内算新的：页面切走再回来不重复登录服务器 */
const FRESH_MS = 5 * 60_000

/**
 * 服务器上的 frps：现在的状态和对它的操作（刷新、重启、停止 / 启动、部署 / 更新、同步参数）。
 * 用户 2026-12-11 要求：已经部署的显示「重新部署」，能看 frps 状态、刷新、重启、更新。
 * 状态每次都登录服务器现查，打开页面时能免密登录就自动查一次
 */
export function useFrps(page: FrpPage) {
  const { data, run, needPw } = page
  /** 正在看「同步前对比」 */
  const [preview, setPreview] = useState(false)
  const s = data?.frps ?? null
  // 查完重取整份状态：查到已装会改部署记录（按钮跟着变成「重新部署」）；有推送时推送也会到
  const reload = async <T>(r: T) => {
    page.setData(await call(C.frp))
    return r
  }
  const host = data?.config.host ?? ''
  const deployedVer = data?.config.deployed.version ?? ''

  // 打开页面时：填了服务器、不用输密码就能登录、最近没查过，就自动查一次（只查不改）。
  // 不看面板有没有记下部署过：服务器可能是别处装的、或者记录被清过，以前因此一直显示「部署到服务器」（用户 2026-12-22）
  useEffect(() => {
    if (!host || needPw || data?.job?.running) return
    if (s && Date.now() - s.checkedAt < FRESH_MS) return
    void call(C.frpsStatus, { body: {} })
      .then(reload)
      .catch(() => {
        // 自动查的失败不弹提示：查不到会记进状态里，页面上写着原因
      })
    // 只在换了服务器、登录方式变了时考虑；查的结果经推送回到 data.frps
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [host, needPw])

  const installed = s ? s.installed : !!deployedVer
  const version = s?.version || deployedVer
  return {
    s,
    host,
    preview,
    setPreview,
    installed,
    /** 服务器上的 frps 比面板带的旧 */
    outdated: installed && !!version && version !== data?.version,
    active: s?.active === 'active',
    /** 查到了、装着、没出错：才有版本这些可写 */
    known: !!s && !s.error && s.installed,
    /** 部署 / 同步只在知道服务器上装没装时给：没查过（也没部署记录）、查不到时按钮会误导成「还没部署」
     *  （用户 2026-12-22：已经装了的服务器还显示部署按钮） */
    showDeploy: !!host && (s ? !s.error : !!deployedVer),
    refresh: () => run('frps', (pw) => call(C.frpsStatus, { body: pw }).then(reload), false),
    act: (action: FrpsAction) =>
      run(`frps-${action}`, (pw) => call(C.frpsAction, { body: { ...pw, action } }).then(reload), false).then((r) => {
        if (!r) return
        toast.success(action === 'restart' ? t('frps 已重启') : action === 'stop' ? t('frps 已停止') : t('frps 已启动'))
      }),
    adoptToken: () =>
      run('frps-token', (pw) => call(C.frpsAdoptToken, { body: pw }).then(reload), false).then((r) => {
        if (r) toast.success(t('本机已改用服务器上的令牌'))
      }),
    deploy: () =>
      run('deploy', (pw) => call(C.frpDeploy, { body: pw }).then(page.setData)).then(() => setPreview(false)),
  }
}

export type Frps = ReturnType<typeof useFrps>
