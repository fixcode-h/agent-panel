/**
 * 演示：命令在哪跑的规则（项目设置 →「测试步骤」页）。判定、列表走 shared/command-rules 的同一份逻辑，数据只在这一页里
 */
import { commandRulesContract as C } from '@shared/api-contract/command-rules'
import { addRun, ruleViews, type CommandRule } from '@shared/command-rules'
import { commandKey } from '@shared/command-scope'
import { fail, parse } from './demo-http'

const rules = new Map<string, Record<string, CommandRule>>() // 演示的规则只在这一页里

function of(projectId: string) {
  let mine = rules.get(projectId)
  if (!mine) {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    mine = {
      'npm run build': addRun(undefined, { ms: 95_000, chars: 2100, at: at(42) }),
      'npm run lint': addRun(undefined, { ms: 21_000, chars: 9800, at: at(65) }),
      'npm run typecheck': addRun(undefined, { ms: 18_000, chars: 300, at: at(12) }),
      'make docs': { runs: [], pin: 'panel' },
    }
    rules.set(projectId, mine)
  }
  return mine
}

export function demoCommandRules(method: string, seg: string[], body: unknown) {
  const [, id, , action] = seg
  const mine = of(id)
  if (method === 'PUT') {
    const b = parse(C.pin.body, body)
    const key = commandKey(b.key)
    if (!key) fail('认不出这条命令的名字：几秒就跑完的命令（读文件、查找、git 本地操作）不用定')
    const { pin: _old, ...rest } = mine[key] ?? { runs: [] }
    if (!b.pin && !rest.runs.length) delete mine[key]
    else mine[key] = b.pin ? { ...rest, pin: b.pin } : rest
  } else if (method === 'POST' && action === 'forget') delete mine[parse(C.forget.body, body).key]
  else if (method !== 'GET') fail('没有这个接口', 404)
  return { rules: ruleViews(mine) }
}
