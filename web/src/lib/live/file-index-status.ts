/**
 * 项目文件索引的状态（项目设置的状态卡、侧栏底部的状态条共用）：先取一次，之后跟着服务端推送的 file-index 事件走，不轮询。
 * 取状态本身会把这个项目的索引拉起来（读回落盘或开始建），所以侧栏一打开项目，索引就开始准备了。
 */
import { useEffect, useState } from 'react'
import { fileIndexContract as C } from '@shared/api-contract/file-index'
import type { FileIndexStatus } from '@shared/file-index/types'
import { call } from '@/lib/api/call'
import { openPageStream } from './page-stream'

/**
 * 界面上显示的阶段：状态卡和侧栏都从这里取，不各自判断（用户 2026-11-23：卡片写「已就绪」、侧栏还在「正在核对」）。
 * 核对中（verifying）索引照常能用，但两处都如实显示在核对，核对完一起变回就绪
 */
export type FileIndexPhase = 'off' | 'building' | 'checking' | 'error' | 'ready'
export function fileIndexPhase(s: FileIndexStatus | undefined): FileIndexPhase {
  if (!s?.enabled || s.state === 'off') return 'off'
  if (s.state === 'error') return 'error'
  if (s.state === 'building') return 'building'
  if (s.state === 'verifying') return 'checking'
  return 'ready'
}

export function useFileIndexStatus(projectId: string | undefined, onError?: (e: Error) => void) {
  const [s, setS] = useState<FileIndexStatus>()
  useEffect(() => {
    setS(undefined)
    if (!projectId) return
    let alive = true
    call(C.status, { params: { id: projectId } })
      .then((x) => alive && setS(x))
      .catch((e) => alive && onError?.(e as Error))
    const take = (m: { projectId: string; status: FileIndexStatus }) => {
      if (alive && m.projectId === projectId) setS(m.status)
    }
    const stream = openPageStream()
    stream.on('file-index', (e) => {
      try {
        take(JSON.parse(e.data))
      } catch {
        // 坏的一条推送不影响下一条
      }
    })
    return () => {
      alive = false
      stream.close()
    }
    // onError 每次渲染都是新的：只按项目重新订阅
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])
  return [s, setS] as const
}
