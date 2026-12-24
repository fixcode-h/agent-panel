/**
 * 规则检查 27：一次运行的模型、地址、密钥要来自同一家供应商。
 * 供应商可以和 CLI 解绑以后，`cliSettings(设置, run.cli)` 取到的是这个 CLI 自己绑的那家，不是这一轮要用的那家：
 * 写错一处，A 家的模型名甚至密钥就会发到 B 家的地址，编译和页面上都看不出来。
 * 对话的选择还要算上临时改道，所以也不直接拿 `agentRun(withTaskModel(…))` 当这一轮的结果。
 * 确实只要这个 CLI 自己那份设置时，在这一行或上一行写 `turn-settings-ok: 原因`。
 */

/** 会真的启动 CLI、发请求、记账的地方：执行、对话，加上起标题、经验、总结、写表单、文档、查模型目录这些小活 */
const RUNS =
  /^server\/(?:exec|tasks|oneshot|experience|summary|docs|usage)\/.+\.ts$|^server\/(?:assist|fix)\.ts$|^server\/cli\/model-agent-run\.ts$/
/** 第二个参数是「某个对象的 cli」：run.cli、started.cli、target.run.cli。只要取的是一次运行的 CLI 就该用 runCliSettings */
const BY_RUN_CLI = /\bcliSettings\((?:[^()]|\([^()]*\))*,\s*[\w.?!]+\.cli\s*,?\s*\)/g
const TASK_RUN = /\bagentRun\(\s*withTaskModel\(/g
/** 改道就在这里叠上去 */
const REDIRECT = 'shared/providers/redirect.ts'

/** files：仓库里的文件（相对路径），read：读一个文件；返回报错的行 */
export function turnSettingsErrors(files, read) {
  const errors = []
  const scan = (f, re, why) => {
    const text = read(f)
    const lines = text.split('\n')
    // 按全文找、不按行找：参数长了会被 Prettier 折成几行
    for (const m of text.matchAll(re)) {
      const i = text.slice(0, m.index).split('\n').length - 1
      if (/^\s*(?:\*|\/\/)/.test(lines[i])) continue
      if (/turn-settings-ok:\s*\S/.test(lines[i]) || /turn-settings-ok:\s*\S/.test(lines[i - 1] ?? '')) continue
      errors.push(`${f}:${i + 1} ${why}：${lines[i].trim()}`)
    }
  }
  for (const f of files) {
    if (!/^(?:server|shared|web\/src)\/.+\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue
    if (RUNS.test(f))
      scan(
        f,
        BY_RUN_CLI,
        '按 CLI 取的设置带的是这个 CLI 自己绑的供应商，不是这一轮用的那家：改用 runCliSettings(设置, run)（shared/settings.ts）',
      )
    if (f !== REDIRECT)
      scan(
        f,
        TASK_RUN,
        '没算上对话里的临时改道（换到备用供应商以后会对不上）：改用 convRun(角色, 对话, 设置)（shared/providers/redirect.ts）',
      )
  }
  return errors
}
