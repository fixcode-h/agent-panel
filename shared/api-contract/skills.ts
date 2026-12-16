/**
 * 技能生效方式、收进面板的接口契约（写法见 ./define.ts，说明见 shared/skills/activation.ts）。
 * 技能库的其他接口（/library/*）还是手写的 request，以后整理时一起挪进来
 */
import { z } from 'zod'
import { SkillActivationInput, type SkillActivationResult } from '../skills/activation.ts'
import { endpoint, shaped } from './define.ts'

export const skillsContract = {
  /** 把一个技能（按名字：面板里用户的、自带的）切成全局或按项目 */
  setActivation: endpoint({
    method: 'PUT',
    path: '/library/skill-activation',
    body: SkillActivationInput,
    res: shaped<SkillActivationResult>(
      z.looseObject({
        name: z.string(),
        activation: z.enum(['global', 'project']),
        moved: z.array(z.string()),
        removed: z.array(z.string()),
        kept: z.array(z.string()),
      }),
    ),
  }),
  /**
   * 把某个 CLI 自己目录里的技能或命令收进面板（ADR 0104 三期）：复制一份到面板的库；
   * move 时原件挪进回收站。面板里已有同名的、又没说 overwrite 时不动，回 exists
   */
  adopt: endpoint({
    method: 'POST',
    path: '/library/adopt',
    body: z.object({
      cli: z.string().min(1).max(60),
      kind: z.enum(['skill', 'command']),
      name: z.string().min(1).max(200),
      move: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    }),
    res: shaped<{ done: boolean; exists: boolean; trash?: string }>(
      z.looseObject({ done: z.boolean(), exists: z.boolean(), trash: z.string().optional() }),
    ),
  }),
}
