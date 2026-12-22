/**
 * 认百度网盘的分享链接：用户多半是把「链接: … 提取码: …」整段贴进来，也可能只贴短地址，
 * 所以在整段文字里找地址和提取码，整理成命令行认得的 https://pan.baidu.com/s/<标识>。
 */
import { t } from '../../i18n.ts'

export interface ShareLink {
  url: string
  /** 提取码；没有就是空串（公开分享） */
  pwd: string
}

/** 提取码固定 4 位字母数字 */
const PWD = /^[A-Za-z0-9]{4}$/
const HOST = String.raw`(?:pan|yun)\.baidu\.com`
const SHORT = new RegExp(String.raw`${HOST}/s/([A-Za-z0-9_-]{5,})`, 'i')
const INIT = new RegExp(String.raw`${HOST}/share/init\?[^\s]*?surl=([A-Za-z0-9_-]{4,})`, 'i')
const PWD_IN_URL = /[?&#]pwd=([A-Za-z0-9]{4})(?![A-Za-z0-9])/i
const PWD_IN_TEXT = /(?:提取码|访问码|密码|pwd|code)\s*[:：=]?\s*([A-Za-z0-9]{4})(?![A-Za-z0-9])/i

export function parseShareInput(input: string): ShareLink | { error: string } {
  const text = input.trim()
  if (!text) return { error: t('先贴一个百度网盘的分享链接') }
  const short = text.match(SHORT)?.[1]
  // 要输提取码的旧式地址 share/init?surl=xxx：等于 /s/1xxx
  const init = short ? undefined : text.match(INIT)?.[1]
  const id = short ?? (init ? `1${init}` : '')
  if (!id) return { error: t('没认出分享链接：要有 pan.baidu.com/s/… 这一段') }
  const pwd = text.match(PWD_IN_URL)?.[1] ?? text.match(PWD_IN_TEXT)?.[1] ?? ''
  return { url: `https://pan.baidu.com/s/${id}`, pwd }
}

export const validPwd = (s: string) => !s || PWD.test(s)
