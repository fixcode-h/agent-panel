/**
 * 编译、测试日志的提炼（工作包 I，「Agent 模式可优化与扩展点」优化 4 的编译日志）：
 * 后台命令以前只把输出结尾 6000 字推回对话，报错在中间、结尾是汇总时会漏掉错误，而那 6000 字又整段进了上下文。
 * 现在边跑边按编译器的格式认出错误和警告行（去重、限条数），推回时只给「退出码 + 错误和警告 + 结尾几十行 + 完整日志的路径」，
 * 成功时只给最后几行。认行只看格式（文件位置 + error / warning、错误码），不猜语义
 */

import { compileHintText, compileLockHint } from './compile/hints.ts'

/** 错误行：MSVC / UBT（a.cpp(12): error C2065:）、gcc / clang（a.c:3:5: error:）、tsc（a.ts(1,2): error TS2322:）、
 * 链接（error LNK2019:）、rustc（error[E0308]:）、行首的 error: / ERROR、UE 日志（LogXxx: Error:）、测试框架的失败行 */
const ERROR_RES = [
  /\b(?:fatal\s+)?error\s+[A-Z]{1,4}\d{2,5}\b/,
  /[:)]\s*(?:fatal\s+)?error\b\s*[:A-Z]/,
  /^\s*(?:fatal\s+)?error(?:\[[A-Z]?\d+\])?\s*:/i,
  /^\s*ERROR\b/,
  /\bLog\w+:\s*Error:/,
  /^\s*(?:FAIL|FAILED|not ok)\b/,
  /^\s*(?:✖|×|✗)\s/,
]
const WARN_RES = [
  /\bwarning\s+[A-Z]{1,4}\d{2,5}\b/,
  /[:)]\s*warning\b\s*[:A-Z]/,
  /^\s*warning(?:\[[A-Z]?\d+\])?\s*:/i,
  /^\s*WARNING\b/,
  /\bLog\w+:\s*Warning:/,
]

/** 列多少条：错误按编译器先报的在前，后面多是连锁报错；警告只是提个醒 */
export const DIGEST_ERRORS = 30
export const DIGEST_WARNINGS = 10
/** 一行最多多长：模板展开的报错一行能有几千字 */
const LINE_MAX = 400

export interface LogDigest {
  errors: string[]
  warnings: string[]
  /** 认出来的总条数（去重后），列出来的只是前几条 */
  errorCount: number
  warningCount: number
  /**
   * 落在这次改到的文件里的警告（createDigest 给了 focus 才有）：UE 编译一次几十上百条警告，前几条多是引擎插件的
   * 「Unknown platform PS5」，和这次改动无关还一直占着上下文（2026-12-11 实跑导出）；给了 focus 时只列这些
   */
  focusWarnings?: string[]
  focusWarningCount?: number
}

// shared 的类型不带 DOM：Node 和浏览器都有全局的 TextDecoder，这里只声明用到的那一点
const Utf8Decoder = (
  globalThis as unknown as { TextDecoder: new (l: string, o: { fatal: boolean }) => { decode(b: Uint8Array): string } }
).TextDecoder

/**
 * 修 UBT 转出来的链接器中文：link.exe 的中文提示被 UBT 按有符号字节一个个转成字符，每个 UTF-8 字节 b 变成 U+FF00+b
 * （「无法打开文件」变成「￦ﾗﾠ￦ﾳﾕ…」，2026-12-11 实跑导出），Agent 看不懂、「文件被占用」的提示也认不出。
 * 只改连着两个以上、拼回去是合法 UTF-8 的那几段，别的原样留着
 */
export function repairSignExtended(line: string): string {
  if (!/[\uFF80-\uFFFF]{2}/.test(line)) return line
  return line.replace(/[\uFF80-\uFFFF]{2,}/g, (run) => {
    const bytes = new Uint8Array([...run].map((c) => c.charCodeAt(0) & 0xff))
    try {
      return new Utf8Decoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return run
    }
  })
}

/** 去掉行首的时间戳、进度前缀，同一条报错在不同时间打印两次算一条 */
const key = (line: string) =>
  line
    .replace(/^\s*\[[^\]]*\]\s*(?:\[[^\]]*\]\s*)*/, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * 某行是不是说的这几个文件之一：按文件名比（日志里有的是绝对路径、有的是相对路径，分隔符也不一样），
 * 文件名前后不能紧挨着别的文件名字符
 */
export function focusMatcher(files: string[]): ((line: string) => boolean) | undefined {
  const names = [
    ...new Set(files.map((f) => f.split(/[\\/]/).pop()?.toLowerCase() ?? '').filter((n) => n.includes('.'))),
  ]
  if (!names.length) return undefined
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|[\\\\/\\s"'(])(?:${names.map(esc).join('|')})(?=$|[\\s"'():,])`, 'i')
  return (line) => re.test(line)
}

/** 边跑边收的提炼器：每来一行 add 一次，跑完取 digest()。保存的行数有上限，长时间的日志也不涨内存 */
export function createDigest(focus?: string[]) {
  const errors = new Set<string>()
  const warnings = new Set<string>()
  let errorCount = 0
  let warningCount = 0
  const inFocus = focus ? (focusMatcher(focus) ?? (() => false)) : undefined
  const focusWarnings = new Set<string>()
  let focusWarningCount = 0
  const seenErr = new Set<string>()
  const seenWarn = new Set<string>()
  const add = (raw: string) => {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) return
    if (ERROR_RES.some((re) => re.test(line))) {
      const k = key(line)
      if (seenErr.has(k)) return
      // 只记已经列出来的那几条的键：超出条数的只计数，seenErr 不会无限增长
      errorCount++
      if (errors.size < DIGEST_ERRORS) {
        seenErr.add(k)
        errors.add(line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line)
      }
      return
    }
    if (WARN_RES.some((re) => re.test(line))) {
      const k = key(line)
      if (seenWarn.has(k)) return
      warningCount++
      if (inFocus?.(line)) {
        focusWarningCount++
        if (focusWarnings.size < DIGEST_WARNINGS) {
          seenWarn.add(k)
          focusWarnings.add(line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line)
        }
      }
      if (warnings.size < DIGEST_WARNINGS) {
        seenWarn.add(k)
        warnings.add(line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line)
      }
    }
  }
  const digest = (): LogDigest => ({
    errors: [...errors],
    warnings: [...warnings],
    errorCount,
    warningCount,
    ...(inFocus ? { focusWarnings: [...focusWarnings], focusWarningCount } : {}),
  })
  return { add, digest }
}

export const digestLines = (lines: string[]) => {
  const d = createDigest()
  for (const l of lines) d.add(l)
  return d.digest()
}

/** 结尾留几行：失败时报错前后的上下文和汇总，成功时只要最后的汇总 */
const TAIL_FAIL_LINES = 40
const TAIL_FAIL_CHARS = 3000
const TAIL_OK_LINES = 5
const TAIL_OK_CHARS = 600
const TAIL_BRIEF_LINES = 8
const TAIL_BRIEF_CHARS = 800

/**
 * 警告那一段：知道这次改了哪些文件（focusWarnings）时只列落在这些文件里的，其余只报条数（成功、失败都一样，
 * 改到的文件里的新警告正是该看的）；不知道时照旧：成功只报条数，失败列前几条
 */
function warningText(d: LogDigest, ok: boolean, logFile: string): string {
  if (d.focusWarnings) {
    const other = d.warningCount - (d.focusWarningCount ?? 0)
    const rest = other > 0 ? `另有 ${other} 条不在这次改到的文件里${logFile ? '，在完整日志里' : ''}。` : ''
    if (!d.focusWarnings.length) return `${d.warningCount} 条警告都不在这次改到的文件里，不用管。`
    const more = (d.focusWarningCount ?? 0) > d.focusWarnings.length ? `，列前 ${d.focusWarnings.length} 条` : ''
    return `这次改到的文件里的警告（${d.focusWarningCount} 条${more}）：${fence(d.focusWarnings.join('\n'))}${rest ? `\n${rest}` : ''}`
  }
  if (ok) return `另有 ${d.warningCount} 条警告${logFile ? '，在完整日志里' : ''}。`
  return `警告（${d.warningCount} 条${d.warningCount > d.warnings.length ? `，列前 ${d.warnings.length} 条` : ''}）：${fence(d.warnings.join('\n'))}`
}

const fence = (s: string) => `\n\`\`\`\n${s}\n\`\`\``

/** 只报状态的结果（UE 编译）失败时带的错误行：前几条、每条截短，总量有上限 */
const BRIEF_ERRORS = 5
const BRIEF_ERROR_CHARS = 300
const BRIEF_TOTAL_CHARS = 1500

/**
 * 只报状态的编译结果失败时带上前几条错误（用户 2026-11-29 定，原来只给日志路径）：
 * 面板读日志时已经按正确的编码解码过，模型自己 rg 日志在 Windows 上常读到乱码，还要多一次调用
 */
export function briefErrorsText(d: Pick<LogDigest, 'errors' | 'errorCount'>): string {
  const out: string[] = []
  let total = 0
  for (const e of d.errors.slice(0, BRIEF_ERRORS)) {
    const line = e.length > BRIEF_ERROR_CHARS ? `${e.slice(0, BRIEF_ERROR_CHARS)}…` : e
    if (out.length && total + line.length > BRIEF_TOTAL_CHARS) break
    out.push(line)
    total += line.length
  }
  if (!out.length) return ''
  const more = d.errorCount > out.length ? `，列前 ${out.length} 条` : ''
  return `错误（${d.errorCount} 条${more}）：${fence(out.join('\n'))}`
}

/**
 * 推回给 Agent 的日志部分（不含开头「跑完了：成功 / 失败」那句）：
 * 成功 → 最后几行 + 警告条数；失败 → 错误行、警告行、结尾几十行。有完整日志文件时写明路径，要细节让它搜那个文件
 */
export function digestText(lines: string[], d: LogDigest, ok: boolean, logFile = ''): string {
  // 失败且认出了错误：错误行已经列出来了，结尾只留几行汇总（UE 编译的结尾多是进度行，留 40 行全是噪声）
  const brief = !ok && d.errors.length > 0
  const tailLines = lines.slice(-(ok ? TAIL_OK_LINES : brief ? TAIL_BRIEF_LINES : TAIL_FAIL_LINES))
  let tail = tailLines.join('\n')
  const maxChars = ok ? TAIL_OK_CHARS : brief ? TAIL_BRIEF_CHARS : TAIL_FAIL_CHARS
  if (tail.length > maxChars) tail = `…${tail.slice(-maxChars)}`
  const parts: string[] = []
  if (!ok && d.errors.length)
    parts.push(
      `错误（${d.errorCount} 条${d.errorCount > d.errors.length ? `，列前 ${d.errors.length} 条` : ''}）：${fence(d.errors.join('\n'))}`,
    )
  if (d.warningCount) parts.push(warningText(d, ok, logFile))
  // 接口没对上的几类编译错误（不是成员、找不到、参数不对、链接找不到）：提醒先查真实签名（shared/compile/hints.ts）
  const hint = ok ? '' : compileHintText(d.errors)
  if (hint) parts.push(hint)
  const lock = ok ? '' : compileLockHint(d.errors)
  if (lock) parts.push(lock)
  if (tail.trim()) parts.push(`输出结尾：${fence(tail)}`)
  if (logFile) parts.push(`完整日志：${logFile}（要细节用 rg 搜这个文件，不要整份读进来）`)
  return parts.join('\n')
}
