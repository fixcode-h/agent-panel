/**
 * 两段文本逐行对上哪些行（不依赖 git）：三方合并（./merge3.ts）和统一差异（./unified.ts）共用。
 * 行内容按字符串比，调用方决定怎么切行、带不带换行符
 */

/**
 * Myers 差分最多走这么多步。每一步要记下那一层的位置，内存是步数的平方：整个文件重新生成过、上万行对不上时
 * 以前能吃掉几个 GB。超过了改用「两边都只出现一次的行」对齐，结果没那么精细，但照样是一份对的差异
 */
const MAX_STEPS = 2000

type Pair = [number, number]

/** 返回 a[i] 和 b[j] 对上的行（i、j 都递增）。先去掉两头相同的部分，只在中间那段上比 */
export function lineMatches(a: readonly string[], b: readonly string[], maxSteps = MAX_STEPS): Pair[] {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const head: Pair[] = Array.from({ length: pre }, (_, i) => [i, i])
  const tail: Pair[] = Array.from({ length: suf }, (_, i) => [a.length - suf + i, b.length - suf + i])
  const A = a.slice(pre, a.length - suf)
  const B = b.slice(pre, b.length - suf)
  const mid = A.length && B.length ? (myers(A, B, maxSteps) ?? anchored(A, B)) : []
  return [...head, ...mid.map(([i, j]): Pair => [i + pre, j + pre]), ...tail]
}

/** Myers 差分；要走的步数超过 maxSteps 时放弃，返回 undefined */
function myers(A: readonly string[], B: readonly string[], maxSteps: number): Pair[] | undefined {
  const n = A.length
  const m = B.length
  const max = Math.min(n + m, maxSteps)
  // trace[d] 存第 d 步结束时 k ∈ [-d, d] 的最远 x（下标 k + d），只存每一步用到的那段
  const trace: Int32Array[] = []
  let v = new Int32Array(3)
  v[1] = 0
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    const cur = new Int32Array(2 * d + 1)
    const get = (k: number) => (k < -(d - 1) || k > d - 1 ? -1 : v[k + d - 1])
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? 0 : k === -d || (k !== d && get(k - 1) < get(k + 1)) ? get(k + 1) : get(k - 1) + 1
      let y = x - k
      while (x < n && y < m && A[x] === B[y]) {
        x++
        y++
      }
      cur[k + d] = x
      if (x >= n && y >= m) found = d
    }
    trace.push(cur)
    v = cur
  }
  if (found < 0) return undefined
  // 从终点往回走，收集对角线上的行
  const mid: Pair[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1]
    const k = x - y
    const at = (kk: number) => (kk < -(d - 1) || kk > d - 1 ? -1 : prev[kk + d - 1])
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const pk = down ? k + 1 : k - 1
    const px = at(pk)
    const py = px - pk
    const sx = down ? px : px + 1
    while (x > sx && y > sx - k) {
      x--
      y--
      mid.push([x, y])
    }
    x = px
    y = py
  }
  while (x > 0 && y > 0) {
    x--
    y--
    mid.push([x, y])
  }
  return mid.reverse()
}

/** 改动太多时的退路：两边都只出现一次的行当锚点（取最长的一串顺序一致的），锚点之间只对上两头连着一样的行 */
function anchored(A: readonly string[], B: readonly string[]): Pair[] {
  const once = (xs: readonly string[]) => {
    const at = new Map<string, number>()
    xs.forEach((l, i) => at.set(l, at.has(l) ? -1 : i))
    return at
  }
  const inB = once(B)
  const pairs: Pair[] = []
  for (const [l, i] of once(A)) {
    const j = inB.get(l)
    if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j])
  }
  pairs.sort((x, y) => x[0] - y[0])
  const out: Pair[] = []
  let i = 0
  let j = 0
  for (const [x, y] of [...increasing(pairs), [A.length, B.length] as Pair]) {
    // 上一个锚点往后、这一个锚点往前，连着一样的行也对上
    while (i < x && j < y && A[i] === B[j]) out.push([i++, j++])
    const back: Pair[] = []
    let p = x
    let q = y
    while (p > i && q > j && A[p - 1] === B[q - 1]) back.push([--p, --q])
    out.push(...back.reverse())
    if (x < A.length) out.push([x, y])
    i = x + 1
    j = y + 1
  }
  return out
}

/** 按第一个数排好的点里，第二个数也递增的最长一串 */
function increasing(pairs: Pair[]): Pair[] {
  const tails: number[] = []
  const prev = new Int32Array(pairs.length).fill(-1)
  pairs.forEach(([, y], i) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]][1] < y) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  })
  const out: Pair[] = []
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]) out.push(pairs[i])
  return out.reverse()
}
