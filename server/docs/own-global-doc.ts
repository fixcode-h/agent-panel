import { createHash } from 'node:crypto'
import { deployTemplate } from '../../shared/deploy.ts'
import { RULE_TEMPLATES } from './rule-templates.ts'

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
const print = (s: string) => [s.length, sha1(s)] as const

/**
 * 全局说明里用户自己写的那部分。以前页面把内置约束整份预填进编辑框，用户点一下保存就存了一份，
 * 之后每个对话都带着它，和角色里本来就有的「通用约束」重复一遍，内置更新了它还是旧的（2026-12-23 核对）。
 *
 * 只认两种情况，认不准就整份保留（宁可重复，不丢用户写的字）：
 * - 正文和某一版内置约束一字不差（不看末尾空白、换行符）：当没写；
 * - 某一版内置约束开头、后面另起一行接着用户的内容：去掉开头那份，后面的原样留着。
 * 只在读的时候算，不改存盘：退回旧版本时数据还是原来那份
 */
export function ownGlobalDoc(
  body: string,
  templates: readonly (readonly [chars: number, sha1: string])[] = [
    print(deployTemplate().trimEnd()),
    ...RULE_TEMPLATES,
  ],
): string {
  const text = body.replaceAll('\r\n', '\n')
  let rest: string | undefined
  for (const [chars, hash] of templates) {
    if (text.length < chars || !/^(?:\n|\s*$)/.test(text.slice(chars)) || sha1(text.slice(0, chars)) !== hash) continue
    const after = text.slice(chars)
    // 一版可能是另一版的开头：取最长的那份，剩下的才全是用户的
    if (rest === undefined || after.length < rest.length) rest = after
  }
  if (rest === undefined) return body
  return rest.trim() ? rest.replace(/^\n+/, '') : ''
}
