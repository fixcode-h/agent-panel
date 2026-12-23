/**
 * 旧数据里预填的整份内置约束要认出来当没写，用户自己加的一个字都不能丢（./own-global-doc.ts）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { deployTemplate } from '../../shared/deploy.ts'
import { ownGlobalDoc } from './own-global-doc.ts'

/** 最早发布的那一版（2026-10-19）的原文：核对登记的指纹和当时真的存下来的内容对得上 */
const FIRST = `# 全局约束

## 语言
始终用中文回答；代码、标识符、命令、日志和报错原文保持原样，不翻译。

## 文件编码
新增或修改的文本文件统一 UTF-8 无 BOM，不批量转换任务范围外文件的编码。
Windows PowerShell 5.1 的 \`-Encoding UTF8\` 会写 BOM，要用 \`New-Object System.Text.UTF8Encoding($false)\`（PowerShell 7 用 \`utf8NoBOM\`）。

## 提问
需要用户决定时，用当前 CLI 的提问方式：推荐的选项放第一位并在末尾标「（推荐）」；每题 2–4 个选项，每个选项一句话说明后果；每轮优先只问一个影响决策的问题。
事实自己查，不拿去问用户。

## 命令执行
- 不弹出新的命令行窗口（不用 start / Start-Process / wt），长驻进程用工具自己的后台方式。
- 向原生命令传中文时不依赖管道默认编码：先设 \`$OutputEncoding = New-Object System.Text.UTF8Encoding($false)\`，或写 UTF-8 临时文件再重定向。
- 写入外部状态（提交说明、changelist 描述）后回读确认，没有连续的 \`?\`。

## 执行纪律
- 每个可验收的改动都走「改 → 验证 → 记录证据」，没有本轮的新鲜验证证据不说完成。
- 同一个错误出现两次回到根因分析，三次就重新规划或报告阻塞。
- 用户说「继续」「自主执行」后，常规步骤不再逐个确认；只在不可逆操作、需求自相矛盾、与已确认的设计冲突、缺外部信息时停下。
- 进度只报：当前做到哪、新的结果和证据、风险、下一步。

## 安全边界
push、PR、改远端、发布、P4 submit、同步整个工作区、切换分支或 client、破坏性清理，都要用户明确授权。
本地提交、pending changelist 不等于已提交到远端。不覆盖、不认领用户已有的改动。
`

test('没改过的内置约束当没写：现在这一版、历史版本、换行符和末尾空白不同', () => {
  for (const body of [
    deployTemplate(),
    FIRST,
    FIRST.trimEnd(),
    `${FIRST}\n \n`,
    FIRST.replaceAll('\n', '\r\n'),
    '',
    ' \n',
  ])
    assert.equal(ownGlobalDoc(body).trim(), '')
})

test('用户加在后面的原样留下；改过、插在中间、加在前面、接在同一行的整份保留', () => {
  const mine = '  - 缩进的一行\n\n## 我的约定\n- 注释用英文写  \n'
  for (const base of [deployTemplate(), FIRST]) {
    assert.equal(ownGlobalDoc(`${base}\n${mine}`), mine)
    assert.equal(ownGlobalDoc(`${base.trimEnd()}\n${mine}`), mine)
    assert.equal(ownGlobalDoc(`${base}\n${mine}`.replaceAll('\n', '\r\n')), mine, '网页存回来的换行符可能是 CRLF')
    for (const kept of [
      base.replace('## 文件编码', `- 我加的\n\n## 文件编码`),
      base.replace('UTF-8', 'GBK'),
      `${mine}\n${base}`,
      `${base.trimEnd()}接着写\n`,
      `${base.trimEnd()} 接着写\n`,
      base.slice(0, -40),
    ])
      assert.equal(ownGlobalDoc(kept), kept)
  }
  assert.equal(ownGlobalDoc('# 全局约束\n\n我自己写的'), '# 全局约束\n\n我自己写的')
})

test('一版正好是另一版的开头时取最长的那版，不把内置的后半截当成用户写的', () => {
  const print = (s: string) => [s.length, createHash('sha1').update(s).digest('hex')] as const
  const list = [print('甲'), print('甲\n乙'), print('甲\n乙\n丙丁')]
  assert.equal(ownGlobalDoc('甲\n乙\n我的', list), '我的')
  assert.equal(ownGlobalDoc('甲\n乙\n', list), '')
  assert.equal(ownGlobalDoc('甲\n我的\n乙', list), '我的\n乙')
})
