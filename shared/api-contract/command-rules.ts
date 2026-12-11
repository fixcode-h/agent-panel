/**
 * 命令在哪跑的规则的接口契约（写法见 ./define.ts）：项目设置 →「测试步骤」页的「命令在哪跑」列表（ADR 0103 第 3.4 节）
 */
import { z } from 'zod'
import { CommandPin, CommandRuleView } from '../command-rules/index.ts'
import { endpoint } from './define.ts'

const List = z.object({ rules: z.array(CommandRuleView) })

export const commandRulesContract = {
  /** 这个项目记下的命令和各自按规则在哪跑 */
  list: endpoint({ method: 'GET', path: '/projects/:id/command-rules', res: List }),
  /** 固定一条命令在哪跑；pin 为空串是取消固定（回到面板学到的结论）。命令没记过也能固定 */
  pin: endpoint({
    method: 'PUT',
    path: '/projects/:id/command-rules',
    body: z.object({ key: z.string().min(1).max(200), pin: z.union([CommandPin, z.literal('')]) }),
    res: List,
  }),
  /** 删掉一条（记下的用时和固定一起清掉，之后重新学） */
  forget: endpoint({
    method: 'POST',
    path: '/projects/:id/command-rules/forget',
    body: z.object({ key: z.string().min(1) }),
    res: List,
  }),
}
