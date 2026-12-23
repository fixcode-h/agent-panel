import { useEffect, useSyncExternalStore } from 'react'
import type { AppReleases, AppUpdateBusy, AppUpdateJob, DataChoice, LocalPackageInfo } from '@shared/version'
import { appContract } from '@shared/api-contract/app'
import { api, request } from './api'
import { call } from './api/call'
import { useData } from './data'
import { t } from '@shared/i18n'

/**
 * 面板版本更新的全局状态：设置里打开「自动检查更新」时，页面打开先检查一次
 * （服务端记着上次检查的时间，最多每 6 小时真去问一次 GitHub），页面一直开着就每小时问一次服务端；
 * 侧栏的「设置」和设置里的「版本更新」共用；安装进度也放在这里，关掉设置再打开不会丢。
 */
interface State {
  data?: AppReleases
  loading: boolean
  job?: AppUpdateJob
  /** 安装完成，正在等新版本的服务起来 */
  restarting?: string
}

let state: State = { loading: false }
const listeners = new Set<() => void>()
const set = (s: Partial<State>) => {
  state = { ...state, ...s }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

let timer: ReturnType<typeof setInterval> | undefined

/**
 * 按设置启停自动检查：打开时先检查一次，之后每小时问一次服务端（没到 6 小时服务端直接回上次的结果）。
 * 重复打开不会重置计时器；check 单独传入，测试可以不真的发请求
 */
export function autoCheck(on: boolean, check: () => void = () => void loadReleases()) {
  if (!on) {
    stopAutoCheck()
    return false
  }
  if (timer) return false
  // 先占位再检查：check 万一同步再调 autoCheck 也不会重复起一个（目前只有 React effect 调它）
  timer = setInterval(() => {
    if (!state.loading && !state.job && !state.restarting) check()
  }, 3600_000)
  check()
  return true
}

export function stopAutoCheck() {
  if (timer) clearInterval(timer)
  timer = undefined
}

/**
 * 检查请求失败时的新状态：只清掉发布列表并记下错误，
 * loadVersion 读到的当前版本 / 是否发布包 / 上一个版本要留着——否则本地服务重启、代理 502 时
 * 会把发布包显示成「从源码运行」，也会让「回到上一个版本」消失
 */
export function failedReleases(data: AppReleases | undefined, error: string): AppReleases {
  return { ...(data ?? { current: '', packaged: false, releases: [] }), releases: [], error }
}

export async function loadReleases(refresh = false) {
  set({ loading: true })
  try {
    set({ data: await api.appReleases(refresh ? 'refresh' : undefined) })
  } catch (e) {
    set({ data: failedReleases(state.data, (e as Error).message) })
  } finally {
    set({ loading: false })
  }
}

/**
 * 只读服务端上次检查存下的发布列表，不访问 GitHub：关着自动检查时打开设置、刷新过页面，
 * 「最近的版本」也直接显示上次的结果，不用每次都点「检查更新」。
 * 已经有列表（这次打开页面检查过）或正在检查时不动它；读失败也不显示错误，只是列表留空
 */
export async function loadCachedReleases() {
  if (state.loading || state.data?.releases.length) return
  try {
    const cached = await api.appReleases('cached')
    // 等待期间用户点了「检查更新」，以那次的结果为准
    // 从没检查过（缓存是空的）时保持「还没有检查过」的提示，不能显示成「已是最新」
    if (state.loading || state.data?.releases.length || cached.error || !cached.releases.length) return
    set({ data: { ...state.data, ...cached } })
  } catch {
    // 读不到缓存只是列表留空，「检查更新」仍然可以点
  }
}

/**
 * 当前版本、是否发布包、上一个版本：只读本地（`/app/version`），不访问 GitHub。
 * 关掉自动检查时也要显示这些本地信息，不能等用户点「检查更新」才出来
 */
export async function loadVersion() {
  try {
    const v = await api.appVersion()
    // 保留已经读到的发布列表、更新和错误，只补本地版本信息
    set({ data: { releases: [], ...state.data, ...v } })
  } catch {
    // 读不到只影响这几项展示；更新检查仍然可以手动点
  }
}

export function useAppUpdate() {
  const s = useSyncExternalStore(subscribe, () => state)
  const { settings } = useData()
  const auto = settings?.autoCheckUpdates ?? false
  useEffect(() => {
    // 设置还没读到时先不动：关着自动检查的用户不该在设置读回来之前先发一次请求
    if (!settings) return
    autoCheck(auto)
    // 只在开关变化时启停；设置里其他字段变化不重新计时。要不要检查只看 autoCheckUpdates
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [auto])
  return s
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 下载并安装某个版本；完成后等服务重启成新版本，再刷新页面 */
export async function installRelease(tag: string) {
  await runJob(() => api.appInstall(tag))
}

/**
 * 本地安装包：把用户选的文件交给服务端，它检查格式、是不是这个系统的包，回包里的版本，
 * 页面拿版本请用户确认后再装（installLocalPackage）。请求体就是文件本身，不转 base64
 */
export const uploadLocalPackage = (file: Blob) =>
  request<LocalPackageInfo>('/app/local-package', {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': 'application/octet-stream' },
  })

/** 选了包又不装：让服务端删掉解压出来的文件；删不掉也只是占点缓存，下次选包时会清 */
export const discardLocalPackage = (id: string) =>
  call(appContract.discardLocalPackage, { params: { id } }).catch(() => {})

/**
 * 用检查过的本地安装包更新：和在线更新一样等任务结束、替换、重启，进度也显示在同一处。
 * data：包是读不全现在这份数据的旧版本时，用户选的是只换程序还是连数据一起
 */
export async function installLocalPackage(id: string, data?: DataChoice) {
  await runJob(() => call(appContract.installLocalPackage, { params: { id }, body: { data } }))
}

/** 下载好的旧版本停在「等你确认」：用户确认了（接着按本地安装包装）或者不装了，都把这次更新收掉 */
export function closeConfirm() {
  if (state.job?.status === 'confirm') set({ job: undefined })
}

/** 开始一次更新并盯到结束：失败时抛出原因，装好后等服务重启成新版本再刷新页面 */
async function runJob(start: () => Promise<AppUpdateJob>) {
  let job: AppUpdateJob
  try {
    job = await start()
  } catch (e) {
    // 已经在更新（409）：把那一次的进度交给界面显示，用户能看到卡在哪、能不能强制更新，
    // 而不是只收到一句「正在更新，请稍等」。服务端超过 10 分钟没进展时会自己作废，重试即可
    const busy = (e as Error & { body?: { busy?: AppUpdateBusy } }).body?.busy
    if (busy) set({ job: busy.job })
    throw e
  }
  set({ job })
  while (job.status === 'running') {
    await sleep(600)
    const next = await api.appInstallJob(job.id).catch(() => null)
    // 装好后服务马上重启：这时查不到进度（连不上，或者新服务里没有这条记录），
    // 不当成失败，按「正在重启」等新版本起来
    if (!next) break
    job = next
    set({ job })
  }
  if (job.status === 'failed') throw new Error(job.error ?? t('更新失败'))
  // 停下来等用户确认（UpdateSection 按 job.pkg 弹确认框）：没装，不会重启
  if (job.status === 'confirm') return
  await waitRestart(job.tag.replace(/^v/, ''))
}

/**
 * 页面打开时接回正在跑的那次更新（刷新过页面、job 丢了）：
 * 不接管的话界面像什么都没发生，再点更新只会收到一句「正在更新」
 */
export async function adoptRunningJob() {
  const busy = await api.appInstallCurrent().catch(() => null)
  if (!busy) return null
  set({ job: busy.job })
  // 接管之后也要接着盯：装完 / 失败 / 重启都要反映到界面上，不能停在接管时那一刻
  if (busy.job.status === 'running') void followJob(busy.job)
  return busy
}

/** 盯着一个还在跑的更新，直到它结束；结束的方式和 installRelease 一致 */
async function followJob(start: AppUpdateJob) {
  let job = start
  while (job.status === 'running') {
    await sleep(600)
    const next = await api.appInstallJob(job.id).catch(() => null)
    if (!next) break
    job = next
    set({ job })
  }
  if (job.status === 'failed' || job.status === 'confirm') return
  // 装好了：服务正在重启，等新版本起来再刷新页面
  await waitRestart(job.tag.replace(/^v/, '')).catch(() => {})
}

/** 下载完了但还有任务、后台任务：停掉它们，马上替换并重启；安装轮询会接着更新进度 */
export async function forceInstallRelease() {
  const job = state.job
  if (!job) return
  set({ job: await api.appForceInstall(job.id) })
}

/** 回到更新前的版本：服务端换回程序文件后重启。force：正在跑的后台任务用户同意停掉；data：连不连数据一起 */
export async function rollbackRelease(o: { force: boolean; data?: DataChoice }) {
  const { version } = await api.appRollback(o)
  await waitRestart(version)
}

/** 重启要几秒；新服务起来、版本对上后刷新页面加载对应的前端 */
async function waitRestart(version: string) {
  set({ restarting: version })
  for (let i = 0; i < 90; i++) {
    await sleep(1000)
    const v = await api.appVersion().catch(() => null)
    if (v?.current === version) {
      location.reload()
      return
    }
  }
  set({ restarting: undefined })
  throw new Error(t('新版本已经装好，但服务没有自动重启成功，请手动重新启动面板'))
}
