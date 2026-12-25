/**
 * 解释器跑的是不是命令里现写的一段脚本：`python - <<'EOF'`、`python -c "…"`、`node -e "…"`、没给脚本文件只喂正文的。
 * 这种每次内容都不一样，没有稳定的名字：按「python -」记用时、记输出，上一段脚本吐了 5000 字，下一段毫不相干的
 * 也被当成同一条命令拦下（用户 2026-12-25 的真实对话）
 */

/** 各解释器现写脚本的选项。跑模块（`python -m pytest`）、跑文件的照常有名字 */
// 模块状态：常量，加载后不改
const INLINE: Record<string, RegExp> = {
  python: /^-\w*c$/,
  py: /^-\w*c$/,
  node: /^(?:-\w*[ep]|--eval|--print)$/,
  bun: /^(?:-e|--eval|-p|--print)$/,
  deno: /^eval$/,
  ruby: /^-\w*e$/,
  perl: /^-\w*[eE]$/,
  php: /^-r$/,
}

/** head 是小写的程序名（shared/command-scope.ts 的 segHead），args 是它后面的部分 */
export function inlineScript(head: string, args: string): boolean {
  // python3、python3.12 和 python 一样
  const re = INLINE[head.replace(/^python[\d.]+$/, 'python')]
  if (!re) return false
  for (const w of args.split(/\s+/)) {
    // 重定向后面的不看：`python <<EOF`、`python < x.py` 都没有写脚本文件
    if (/^\d*[<>|&]/.test(w)) return true
    if (!w) continue
    if (w === '-' || re.test(w)) return true
    // -m 后面是模块名；第一个不是选项的词就是脚本文件
    if (w === '-m' || !w.startsWith('-')) return false
  }
  // 后面什么都没写：读标准输入，或者只看版本号
  return true
}
