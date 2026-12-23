import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { local } from '@/lib/prefs'
import type { RichInputHandle } from './RichInput'

/**
 * 输入框里还没发出去的内容：每个对话各自记住（localStorage），切到别的对话再回来还在（刷新页面也在），发出去后清空。
 * 行内卡片（Skill、图片）也是文字的一部分，按原样存着。
 */
const DRAFT = 'chat-draft:'
/** 从别处往草稿后面接了一段：本页开着的输入框听它跟着更新（detail 是草稿的键和接的内容） */
const APPENDED = 'agent-panel:draft-appended'

/** 从别处预先写好某个输入框的草稿（Chat「在项目里继续」把话放进项目的新建输入框）；存不了时什么都不做 */
export function presetDraft(key: string, text: string) {
  local.set(DRAFT + key, text)
}

/** 接在已有内容后面：空一行再接 */
export const joinDraft = (old: string, text: string) => (old.trim() ? `${old.replace(/\s+$/, '')}\n\n${text}` : text)

/**
 * 在某个输入框的草稿后面接一段（插件「带进对话」）。这个输入框正开着时马上看得见：
 * 以前只写存储，开着的输入框不动，看着像没反应，再打一个字还会把接上去的冲掉
 */
export function appendDraft(key: string, text: string) {
  local.set(DRAFT + key, joinDraft(local.get(DRAFT + key) ?? '', text))
  window.dispatchEvent(new CustomEvent(APPENDED, { detail: { key, text } }))
}

/** 订阅某个草稿被接了一段；返回取消订阅 */
export function onDraftAppended(key: string, fn: (text: string) => void) {
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ key: string; text: string }>).detail
    if (d.key === key) fn(d.text)
  }
  window.addEventListener(APPENDED, h)
  return () => window.removeEventListener(APPENDED, h)
}

interface DraftState {
  key: string
  text: string
  /** 刚从别处接了几段（自己一打字就清掉）：变了就把光标挪到末尾 */
  appended?: number
}

/** 一个输入框的草稿。editor 给了时，从别处接了一段以后光标跟到末尾：内容长时新接的在下面看不见 */
export function useDraft(key: string, editor?: RefObject<RichInputHandle | null>) {
  const read = (k: string) => (k ? (local.get(DRAFT + k) ?? '') : '')
  const [state, setState] = useState<DraftState>(() => ({ key, text: read(key) }))
  // 同一个输入框换了对话：换成那个对话的草稿
  const cur = state.key === key ? state : { key, text: read(key) }
  if (cur !== state) setState(cur)
  const set = useCallback(
    (v: string) => {
      setState({ key, text: v })
      if (v) local.set(DRAFT + key, v)
      else local.remove(DRAFT + key)
    },
    [key],
  )
  useEffect(() => {
    if (!key) return
    // 接在输入框现在的内容后面，不重读存储：浏览器不让存时存储是空的，重读会把用户正写着的冲掉
    return onDraftAppended(key, (text) =>
      setState((s) => (s.key === key ? { key, text: joinDraft(s.text, text), appended: (s.appended ?? 0) + 1 } : s)),
    )
  }, [key])
  // 用 layout effect（输入框自己先画好，再轮到这里）：晚一步的话马上打的字会落在最前面
  useLayoutEffect(() => {
    const el = cur.appended ? editor?.current?.element() : null
    if (!el) return
    // 触屏上不抢焦点（会弹键盘），只滚到末尾
    if (window.matchMedia?.('(pointer: fine)').matches) {
      el.focus()
      editor?.current?.setCaret(Number.MAX_SAFE_INTEGER)
    }
    el.scrollTop = el.scrollHeight
  }, [cur.appended, editor])
  return [cur.text, set] as const
}
