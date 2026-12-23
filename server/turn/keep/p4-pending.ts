/**
 * 一批文件在 P4 里算不算「还没提交的改动」（./since.ts 用）：只问、不改。
 * 签出着的问 fstat；没签出的问 reconcile -n，它按库里的版本比内容，.p4ignore 里写了的不列
 */
import path from 'node:path'
import { p4Runner, parseZtag, type P4Run } from '../../p4-split.ts'
import { detectVcs } from '../../vcs/detect.ts'
import { p4Esc } from '../../vcs/p4-path.ts'
import { p4Why } from '../../vcs/p4-why.ts'
import { absKey } from './ledger.ts'

/**
 * opened 签出着；differs 没签出、和库里的不一样（改了、删了）；unknown 库里没有、也没 add；same 和库里一样，或者是忽略的；
 * back 和库里一样，但那一版比 since 还早：不是之后提交、同步来的，是把改动退回去了（p4 revert）。给了 since 才分得出
 */
export type P4Pending = 'opened' | 'differs' | 'unknown' | 'same' | 'back'

/** 一条命令带的文件数：Windows 上命令行最长 32K 字符 */
const CHUNK = 50
const WAIT_MS = 8_000

/** 键就是传进来的相对路径；问不到（连不上、没登录）返回 undefined */
export async function p4Pending(dir: string, files: string[], since = 0): Promise<Map<string, P4Pending> | undefined> {
  const root = (await detectVcs(dir)).root
  return p4PendingWith(p4Runner(dir, { auto: root, timeoutMs: WAIT_MS }), dir, files, since)
}

export async function p4PendingWith(run: P4Run, dir: string, files: string[], since = 0) {
  const out = new Map<string, P4Pending>()
  for (let i = 0; i < files.length; i += CHUNK) {
    const part = files.slice(i, i + CHUNK)
    const abs = (f: string) => path.join(dir, f)
    const st = await run(['-ztag', 'fstat', '-T', 'clientFile,action', ...part.map((f) => p4Esc(abs(f)))])
    if (p4Why(st.err)) return undefined
    const opened = new Set(parseZtag(st.out).flatMap((x) => (x.clientFile && x.action ? [absKey(x.clientFile)] : [])))
    const rest = part.filter((f) => !opened.has(absKey(abs(f))))
    for (const f of part) out.set(f, opened.has(absKey(abs(f))) ? 'opened' : 'same')
    if (!rest.length) continue
    const rec = await run(['-ztag', 'reconcile', '-n', ...rest.map((f) => p4Esc(abs(f)))])
    const got = new Map(
      parseZtag(rec.out).flatMap((x) => (x.clientFile ? [[absKey(x.clientFile), x.action ?? ''] as const] : [])),
    )
    if (!got.size && p4Why(rec.err.replace(/^.*no file\(s\) to reconcile.*$/gim, ''))) return undefined
    for (const f of rest) {
      const action = got.get(absKey(abs(f)))
      if (action) out.set(f, action === 'add' ? 'unknown' : 'differs')
    }
    const same = since ? rest.filter((f) => out.get(f) === 'same') : []
    if (!same.length) continue
    // 写成 文件#have 时 headTime 是手上这一版提交的时间，只精确到秒
    const have = await run(['-ztag', 'fstat', '-T', 'clientFile,headTime', ...same.map((f) => `${p4Esc(abs(f))}#have`)])
    const old = parseZtag(have.out).filter((x) => x.clientFile && Number(x.headTime) < Math.floor(since / 1000))
    const back = new Set(old.map((x) => absKey(x.clientFile)))
    for (const f of same) if (back.has(absKey(abs(f)))) out.set(f, 'back')
  }
  return out
}
