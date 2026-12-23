/** 换上另一个版本的程序：更新、本地安装包、退回上一个版本。需要时连数据一起换（data-choice.ts），没换成就都换回来 */
import { rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { DataGap } from '../../shared/data.ts'
import { t } from '../../shared/i18n.ts'
import type { DataChoice } from '../../shared/version.ts'
import { log } from '../log.ts'
import { appDir } from '../paths/app.ts'
import { CACHE_DIR } from '../store.ts'
import { switchData } from './data-choice.ts'
import { PREVIOUS, apply, backup, selfCheck } from './program-files.ts'

interface Switch {
  /** 那个版本读不全现在的数据时才有 */
  gap: DataGap | undefined
  choice: DataChoice | undefined
  /** 换数据之前再问一次能不能动，返回不能动的原因 */
  blocked: () => string
}

/** 把数据也换回来；换不回来时原因要接在报错后面，不能悄悄吞掉（下次启动会再换一次，见 backup/import.ts） */
const undo = (undoData: () => Promise<void>) =>
  undoData().then(
    () => '',
    (e: Error) => t('。数据也没能换回来：{error}，重启面板会再试一次', { error: e.message }),
  )

/** 换上 src 里的程序文件：先把当前版本整个留一份，中途出错或新版本加载不了就换回来，data/ 不动 */
export async function replaceProgram(o: Switch & { src: string; phase: (text: string) => void }) {
  const dir = appDir()
  if (o.gap && o.choice === 'restore') o.phase(t('还原数据'))
  const undoData = await switchData(o.gap, o.choice, o.blocked)
  o.phase(t('替换文件'))
  try {
    await backup(dir, PREVIOUS())
  } catch (e) {
    throw new Error((e as Error).message + (await undo(undoData)))
  }
  try {
    await apply(o.src, dir)
    o.phase(t('检查新版本'))
    await selfCheck(dir)
  } catch (e) {
    log.error('update', '新版本没能装好，退回原来的版本', e)
    // 退回也失败时要说出来：程序文件可能是新旧混在一起的，不能当作已经退回
    const back = await apply(PREVIOUS(), dir).then(
      () => '',
      (b: Error) => b.message,
    )
    const data = await undo(undoData)
    if (back)
      throw new Error(
        t('新版本没能装好：{error}。退回原来的版本也失败了：{back}。请关掉 Agent 面板后重新解压原来的包', {
          error: (e as Error).message,
          back,
        }) + data,
      )
    throw new Error(t('新版本没能装好，已经退回原来的版本：{error}', { error: (e as Error).message }) + data)
  }
}

/** 和留着的上一个版本互换，换完还可以再换回来 */
export async function rollbackProgram(o: Switch) {
  const dir = appDir()
  const swap = path.join(CACHE_DIR, 'updates', 'rollback')
  const undoData = await switchData(o.gap, o.choice, o.blocked)
  let saved = false
  try {
    await backup(dir, swap)
    saved = true
    await apply(PREVIOUS(), dir)
    await rm(PREVIOUS(), { recursive: true, force: true })
    await rename(swap, PREVIOUS())
  } catch (e) {
    // 当前版本没留全就出错的，程序文件还没动过，不能拿半份去盖
    if (saved) await apply(swap, dir).catch((b) => log.error('update', '退回失败，当前版本也没能放回去', b))
    await rm(swap, { recursive: true, force: true }).catch(() => {})
    throw new Error((e as Error).message + (await undo(undoData)))
  }
}
