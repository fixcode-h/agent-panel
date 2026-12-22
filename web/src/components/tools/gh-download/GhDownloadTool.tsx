import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatBytes } from '@shared/memory'
import { AUTO_SOURCE, downloadSourceRows, normalizeGithubInput } from '@shared/tools/gh-download'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import { SplitPanes } from '@/components/ui/split-pane'
import { StatusPill } from '@/components/ui/status-pill'
import { local } from '@/lib/prefs'
import { ToolFrame } from '../frame/ToolFrame'
import { useSpeeds } from '../use-speeds'
import { GhAddressBar } from './GhAddressBar'
import { GhJobs } from './GhJobs'
import { GhSources } from './GhSources'
import { useGhDownloads } from './use-gh-downloads'

/** 本机记住上次选的来源和目录：只是顺手，丢了按默认 */
const PREF_KEY = 'tools:gh-download'
function loadPref(): { source?: string; dir?: string } {
  try {
    return JSON.parse(local.get(PREF_KEY) || '{}') as { source?: string; dir?: string }
  } catch {
    // 存的内容不是合法 JSON（手改过）：按没存过处理
    return {}
  }
}
const savePref = (p: { source: string; dir: string }) => local.set(PREF_KEY, JSON.stringify(p))

/**
 * 小工具「GitHub 加速下载」：贴一个 GitHub 地址（文件、Release 附件、仓库、分支），挑一个来源下载到本机。
 * 版式照下载器：最上面整条是地址，下面左边大半是下载记录，右边是来源（可拖宽）。
 * 来源就是「设置 · 网络与代理 · GitHub 下载来源」那张表（含预置的 gh-proxy），在那里加镜像、调顺序；
 * 「自动」按那张表的顺序试，卡住就换下一个。也能只拿加速后的地址，交给浏览器或别的下载器。
 */
export function GhDownloadTool() {
  const { data, error, set } = useGhDownloads()
  const [pref] = useState(loadPref)
  const [input, setInput] = useState('')
  const [source, setSource] = useState(pref.source ?? AUTO_SOURCE)
  const [dir, setDir] = useState(pref.dir ?? '')
  const [busy, setBusy] = useState(false)

  const norm = input.trim() ? normalizeGithubInput(input) : null
  const url = norm && 'url' in norm ? norm.url : ''
  const rows = useMemo(() => downloadSourceRows(data?.sources ?? [], url), [data?.sources, url])
  // 选过的来源这次不适用（例如只能下单个文件的 jsDelivr），回到自动；没贴地址时原样显示选的
  const chosen = rows.find((r) => r.key === source)
  const pick = chosen && (!url || chosen.url) ? source : AUTO_SOURCE
  const first = pick === AUTO_SOURCE ? rows.find((r) => r.enabled && r.url) : chosen
  const speeds = useSpeeds(data?.jobs ?? NONE)
  const running = data?.jobs.filter((j) => j.status === 'running') ?? []
  const speed = running.reduce((n, j) => n + (speeds[j.id] ?? 0), 0)

  const start = async (address = input, src = pick) => {
    setBusy(true)
    try {
      const job = await call(C.ghDownloadStart, { body: { url: address, source: src, dir: dir.trim() || undefined } })
      savePref({ source: src, dir: dir.trim() })
      set((d) => ({ ...d!, jobs: [job, ...d!.jobs.filter((j) => j.id !== job.id)] }))
      if (address === input) setInput('')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ToolFrame
      status={
        running.length > 0 && (
          <StatusPill tone="run" spin>
            {speed
              ? t('{n} 个在下载 · {speed}/秒', { n: running.length, speed: formatBytes(speed) })
              : t('{n} 个在下载', { n: running.length })}
          </StatusPill>
        )
      }
    >
      {error && !data ? (
        <p className="px-4 py-6 text-body text-warning md:px-5">{t('读取失败：{error}', { error: error.message })}</p>
      ) : (
        <>
          <GhAddressBar
            input={input}
            onInput={setInput}
            norm={norm}
            first={first}
            auto={pick === AUTO_SOURCE}
            dir={dir}
            onDir={setDir}
            defaultDir={data?.defaultDir ?? ''}
            busy={busy}
            onStart={() => void start()}
          />
          <SplitPanes
            id="tools-gh-sources"
            at="md"
            size="400px"
            min={300}
            mainMin={380}
            pane={<GhSources rows={rows} pick={pick} onPick={setSource} url={url} />}
          >
            <GhJobs jobs={data?.jobs} speeds={speeds} busy={busy} onRetry={(j) => void start(j.input, j.pick)} />
          </SplitPanes>
        </>
      )}
    </ToolFrame>
  )
}

/** 还没取到数据时的空列表：每次渲染用同一个，速度钩子不会白算 */
const NONE: never[] = []
