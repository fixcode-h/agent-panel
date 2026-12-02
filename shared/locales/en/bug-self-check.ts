/** Bug 报告上的「Agent 亲手验证」「还没验到」（ADR 0092） */
export const EN_BUG_SELF_CHECK: Record<string, string> = {
  'Agent 亲手验证': 'Verified by the agent',
  还没验到: 'Not verified yet',
  编辑器世界: 'Editor world',
  独立游戏: 'Standalone game',
  服务端: 'Server',
  真机日志: 'Device log',
  单测: 'Unit test',
  真实流程: 'Real flow',
  构造故障: 'Injected fault',
  直接调接口: 'Direct call',
  测试脚本: 'Test script',
  改前如期失败: 'Failed before, as expected',
  改后通过: 'Passed after',
  没过: 'Failed',
  观察: 'Observed',
  改前改后: 'Before and after',
  '报告：{name} succeeded={ok}{run}': 'Report: {name} succeeded={ok}{run}',
  '它自己在现场看到的，原文面板逐字核对过（引用的编号见「原文」）。':
    'What it saw for itself on site; the panel checked the quoted output word for word (see "Quotes" for the numbers).',
  证明什么: 'Proves',
  在哪: 'Where',
  手段: 'How',
  '调用栈每一跳、影响面每一条都有自证或验证记录。':
    'Every step of the call stack and every impact area has a self-check or verification record.',
  '调用栈这几跳没在真实流程里走过：{hops}': 'These call stack steps were not walked through in a real flow: {hops}',
  '出错条件是构造出来的（{ids}）：真实环境里它怎么出现的还没验证':
    'The fault condition was injected ({ids}): how it arises in the real environment is not verified yet',
  '影响面还没有验证记录：{areas}': 'No verification record yet for these impact areas: {areas}',
  '它跑过测试脚本：改前失败、改后通过，影响面也都验了。确认后直接收尾，不再单独请你验证':
    'It ran the test script: failed before, passed after, and every impact area was checked. Once you approve it wraps up without asking you to verify separately',
  '测试脚本改前失败、改后通过，验证和修复一起通过了，它在收尾':
    'The test script failed before and passed after, so the fix and verification passed together; it is wrapping up',
  '它自己跑过测试脚本（改前失败、改后通过），影响面也都验了：看下面改了哪些代码、为什么这么改，没问题就确认，验证一起算通过；对哪几行有疑问就选中标注':
    'It ran the test script itself (failed before, passed after) and checked every impact area: review what code changed and why below. Approve if it looks right and verification counts as passed too; select any lines you question to annotate them',
  '你确认了第 {n} 版的修复，测试脚本改前失败、改后通过，验证一起通过':
    'You approved fix v{n}; the test script failed before and passed after, so verification passed too',
}
