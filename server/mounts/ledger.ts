/**
 * 挂载的账本 config/agent-mounts.json 的读写（格式见 shared/mounts/ledger.ts，ADR 0113）。
 * 本机的账：记的是这台电脑上 Agent 的配置里现在有什么，不跟着备份换（server/backup/machine-files.ts）
 */
import { MountLedger, type AgentMount } from '../../shared/mounts/ledger.ts'
import { log } from '../log.ts'
import { archiveBrokenFile, dataPath, readJson, writeJsonAtomic } from '../store.ts'

const FILE = () => dataPath('config/agent-mounts.json')
const empty = (): MountLedger => ({ version: 2, agents: {} })

export async function readLedger(): Promise<MountLedger> {
  const raw = await readJson(FILE())
  if (raw === undefined) return empty()
  const p = MountLedger.safeParse(raw)
  if (p.success) return p.data
  // 还没迁过来的旧格式、或者坏了：当成没有账，文件不动（写的时候先留档，见 writeLedger）
  log.warn('mounts', '挂载的账本读不懂，先当成没有挂载', { error: p.error.message.slice(0, 300) })
  return empty()
}

export async function writeLedger(next: MountLedger): Promise<void> {
  const raw = await readJson(FILE())
  // 读不懂的那份是唯一知道以前写了哪几处的东西，盖掉之前留一份
  if (raw !== undefined && !MountLedger.safeParse(raw).success) await archiveBrokenFile(FILE(), '换成新账本之前留档', 0)
  // 里面有发给 Agent 的接入方编号，只给自己读
  await writeJsonAtomic(FILE(), next, false, 0o600)
}

/** 这个 Agent 的一份账；没挂过（或已经全部撤掉）为空 */
export const mountOf = async (cli: string): Promise<AgentMount | undefined> => (await readLedger()).agents[cli]

/** 账上什么都没有时用的空账：查「文件里有面板的标记」、照标记撤 */
export const NO_MOUNT: AgentMount = { via: 'native', at: '', writes: [], created: [], clients: {} } // 模块状态：常量，加载后不改
