/** 技能链接怎么放、怎么换、怎么撤（认和删在 ../edit/link.ts，清理脚本也用；这里管放上去、次序、退回和报错） */
import { symlink } from 'node:fs/promises'
import path from 'node:path'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import { readTree } from '../../bundled-skills.ts'
import { writeTree } from '../dir/write-tree.ts'
import { COPY_MARK, linkState, linkTarget, removeLink } from '../edit/link.ts'
import type { LinkWant, LinkWrite } from '../edit/writes.ts'
import type { Changes } from './files.ts'
import { changedError, occupiedError } from './messages.ts'

/** 建不了链接（网络盘、不支持链接的文件系统、策略不让）才改成复制；没权限写、位置被占了，复制一样不行，照原样报 */
const NO_LINK = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'EXDEV', 'UNKNOWN']

/** 放上链接（那个位置现在是空的）；建不了就复制一份。返回用的是哪种 */
export async function makeLink(file: string, target: string, link: typeof symlink = symlink): Promise<'link' | 'copy'> {
  try {
    await link(path.resolve(target), file, process.platform === 'win32' ? 'junction' : 'dir')
    return 'link'
  } catch (e) {
    if (!NO_LINK.includes((e as NodeJS.ErrnoException).code ?? '')) throw e
    await syncCopy(file, target)
    return 'copy'
  }
}

/** 让复制的那份和挂载目录一样：只动有变化的文件，Agent 正在读别的技能时不受影响 */
export async function syncCopy(file: string, target: string): Promise<void> {
  // 记号最先放好：复制到一半断了，下次也认得出是面板的
  const mark = new Map([[COPY_MARK, Buffer.from(target, 'utf8')]])
  if (!(await linkTarget(file))) await writeTree(file, mark)
  await writeTree(file, new Map([...mark, ...(await readTree(target))]))
}

/** 写之前先问：别人的东西不碰，别的数据目录放的要用户确认。不写任何东西 */
export async function checkLink(want: LinkWant, old: LinkWrite | undefined, force: boolean): Promise<void> {
  const now = await linkState(want.file, want.target)
  if (now === 'other') throw occupiedError(want.file)
  if (now !== 'panel' || force) return
  // 指着账上记的那个目录的是我们自己的（数据目录搬了家），别的要先问
  if (!old || (await linkState(old.file, old.target)) !== 'ok') throw changedError()
}

/** 放上，或换成指向新的目录 */
export async function putLink(ch: Changes, want: LinkWant): Promise<MountWrite> {
  const { file, target } = want
  const now = await linkTarget(file)
  const same = (await linkState(file, target)) === 'ok'
  if (same && now!.mode === 'link') return { kind: 'link', file, target, mode: 'link' }
  if (same) {
    // 复制的那份跟着内容更新；失败留着更新了一半的也没关系，下次接着补
    await syncCopy(file, target)
    return { kind: 'link', file, target, mode: 'copy' }
  }
  await ch.parents(file)
  if (now) await dropLink(ch, file, now)
  let mode: 'link' | 'copy' = 'link'
  await ch.step(
    file,
    async () => {
      mode = await makeLink(file, target)
    },
    () => removeLink(file),
  )
  return { kind: 'link', file, target, mode }
}

async function dropLink(ch: Changes, file: string, now: { to: string; mode: 'link' | 'copy' }) {
  await ch.step(
    file,
    () => removeLink(file),
    // 复制的那份退回时重新复制：内容本来就是从挂载目录来的
    () => (now.mode === 'link' ? makeLink(file, now.to) : syncCopy(file, now.to)),
  )
}

/** 撤掉账上的一个链接。位置上已经换成别的东西的不碰，也不再算我们的 */
export async function undoLink(ch: Changes, w: LinkWrite): Promise<void> {
  const now = await linkTarget(w.file)
  if (now && (await linkState(w.file, w.target)) === 'ok') await dropLink(ch, w.file, now)
}
