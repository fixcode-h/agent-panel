/** 给面板外 Agent 的通用约定的接口契约（ADR 0108、0113，写法见 ./define.ts）。正式后端 server/shared-doc/api.ts */
import { z } from 'zod'
import { SharedDocSave, type SharedDocState } from '../shared-doc/schema.ts'
import { endpoint, shaped } from './define.ts'

const State = shaped<SharedDocState>(
  z.looseObject({ path: z.string(), body: z.string(), skills: z.array(z.unknown()), content: z.string() }),
)

export const sharedDocContract = {
  /** 现在的通用约定；skills、content 是旧挂法那一份（shared/AGENTS.md）的样子，只读，不写文件 */
  state: endpoint({ method: 'GET', path: '/shared-doc', res: State }),
  save: endpoint({ method: 'PUT', path: '/shared-doc', body: SharedDocSave, res: State }),
}
