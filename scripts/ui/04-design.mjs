/**
 * 界面检查分片：模式切换只有 Agent / Chat、旧的 UI 设计地址转到插件整页、命令面板
 * UI 设计页本身搬进了插件（fixcode-h/agent-plugins 的 ui-design），它的界面在插件那边测
 *
 * 连真实服务端跑（正式版前端 + 假 CLI，见 harness.mjs 的 runRealShard）：数据经真实接口备。
 * 总入口 scripts/ui-check.mjs 并行跑全部分片并汇总。
 */
import { runRealShard } from './harness.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await api.setupBase()
  const p = await page({ width: 1440, height: 900 })
  // 侧栏顶上的模式切换只有 Agent 和 Chat 两个：UI 设计、模型设计都是插件的整页，入口在图标栏（ADR 0059，插件接口 5）
  await p.goto(base + '#/home')
  const modes = await p.getByRole('radiogroup', { name: '模式' }).first().getByRole('radio').count()
  if (modes !== 2) errors.push(`模式切换应该只有 Agent、Chat 两个，现在是 ${modes} 个`)
  await check(p, '模式切换-两个', ['新建任务'])
  await p.keyboard.press('Control+k')
  await check(p, '命令面板', ['新建聊天'])
  await p.keyboard.press('Escape')
})
