/**
 * 别处来的一份挂载账（备份里的）里，说的就是这台电脑的那几个 Agent。
 * 换了空的数据目录再导入自己的备份时用（server/backup/machine-files.ts）。一处都对不上的 Agent 不认；
 * 有一处对得上就整份接过来：其余的是用户后来改了、删了，页面上照样要说出来、问过才动，丢掉它们反而会当成没写过、又给写回去
 */
import { getCli } from '../../shared/clis.ts'
import { MountLedger } from '../../shared/mounts/ledger.ts'
import type { MountProblemCode } from '../../shared/mounts/schema.ts'
import { liftMountLedger } from '../migrations/0026-agent-mounts.ts'
import { inspectWrites } from './pointers/index.ts'

/** 这几种说的不是「那一处不是面板写的样子」：约定被别的文件顶替；挂载目录不在备份里，导入后才重新生成；钩子等用户点信任 */
const STILL_OURS: MountProblemCode[] = ['overridden', 'target', 'untrusted']

/** 旧版本导出的备份里是旧格式的账本：先换成新的再核对。一个都对不上时返回空对象，调用方就当没有账本 */
export async function mountsStillHere(raw: unknown): Promise<MountLedger | Record<string, never>> {
  const p = MountLedger.safeParse(liftMountLedger(raw))
  if (!p.success) return {}
  const agents: MountLedger['agents'] = {}
  for (const [cli, m] of Object.entries(p.data.agents)) {
    const def = getCli(cli)
    if (!def?.globalDoc) continue
    for (const w of m.writes) {
      const found = await inspectWrites(def, { ...m, writes: [w] })
      if (found.some((x) => !STILL_OURS.includes(x.code))) continue
      agents[cli] = m
      break
    }
  }
  return Object.keys(agents).length ? { version: 2, agents } : {}
}
