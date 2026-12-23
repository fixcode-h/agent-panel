/**
 * 给没有 P4 配置文件的目录建一个（用户 2026-12-23：「目标目录没有 p4config.txt 时，自己创建一个」）：
 * 面板按根目录认出工作区（./p4-workspace.ts）后，把 P4CLIENT 写进去，以后面板、Agent 和用户在那里直接跑 p4 都是对的。
 * 建在目标目录里、不建在工作区根目录：配置文件管它下面的所有目录，建在上面会把旁边别的目录（可能就是来源项目）也换了工作区。
 * 只新建、不改已有的；建完用 p4 自己核对一遍，不起作用就删掉刚建的那份，不留一个会误导人的文件
 */
import { existsSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { EOL } from 'node:os'
import path from 'node:path'
import { isInside, parentDir } from '../../shared/doc-root.ts'
import { parseZtag, type P4Run } from '../p4-split.ts'
import { optionsOf, setValue, type P4Workspace } from './p4-workspace.ts'

/** dir 往上到 root（含）的每一层：p4 从当前目录往上找，用最近的那个配置文件 */
function levels(dir: string, root: string) {
  const out = [dir]
  for (let at = dir; at !== root && isInside(at, root);) {
    const up = parentDir(at)
    if (up === at || !isInside(up, root)) break
    out.push(up)
    at = up
  }
  return out
}

/** 已有的配置文件和要用的设置哪里对不上：只比要用的那几项，别的（可能有密码）不看也不提 */
async function mismatch(file: string, settings: Record<string, string>) {
  const text = await readFile(file, 'utf8').catch(() => '')
  const bad = Object.entries(settings).flatMap(([k, v]) => {
    const has = setValue(text, k)
    return has === v ? [] : [has ? `${k} 写的是 ${has}（应该是 ${v}）` : `没写 ${k}（应该是 ${v}）`]
  })
  return bad.join('，')
}

/**
 * 在 dir 里建配置文件，返回一句给用户和 Agent 看的说明；工作区是 p4 自己认出来的（本来就有配置）返回空串。
 * plain 是在 dir 里不带任何选项跑的 p4：文件名（P4CONFIG）问它，建完也用它核对——只有它认出同一个工作区才算数
 */
export async function ensureP4Config(ws: P4Workspace, dir: string, plain: P4Run): Promise<string> {
  if (!ws.found) return ''
  const { root, settings, closer } = ws.found
  const byHand = `自己在那里跑 p4 时要带上 ${optionsOf(settings).join(' ')}`
  const lead =
    `目标目录里 p4 自己认不出工作区，面板认出来是工作区「${ws.client}」` +
    (closer ? `（根目录更贴近它的 ${closer} 只能在别的机器上用；要是换过电脑名，请用户改那个工作区的 Host）` : '')
  const name = setValue((await plain(['set', '-q', 'P4CONFIG'])).out, 'P4CONFIG')
  // P4CONFIG 没设时 p4 不看任何配置文件，建了也白建；改它是改用户整台机器的设置，不替用户做
  if (!name || /[\\/;*?"<>|]/.test(name))
    return `${lead}；这台机器没有设 P4CONFIG（或设的不是一个文件名），建 p4config.txt 不起作用，所以没建，${byHand}。`
  const has = levels(ws.dir, root).find((d) => existsSync(path.join(d, name)))
  if (has) {
    const old = path.join(has, name)
    const why = (await mismatch(old, settings)) || 'p4 没有按它走'
    return `${lead}；${old} 已经有了，没有改它：${why}。请用户看一下要不要改；改好之前${byHand}。`
  }
  const file = path.join(dir, name)
  const body = Object.entries(settings).map(([k, v]) => `${k}=${v}${EOL}`)
  try {
    // wx：正好有人同时建了就不覆盖
    await writeFile(file, body.join(''), { flag: 'wx' })
  } catch (e) {
    return `${lead}；想在那里建 ${file} 没成功（${(e as Error).message}），${byHand}。`
  }
  const now = parseZtag((await plain(['-ztag', 'info'])).out)[0]?.clientName
  if (now === ws.client) return `${lead}，已经建好 ${file}（${body.join('').trim().split(EOL).join('，')}）。`
  await unlink(file).catch(() => {})
  return `${lead}；建了 ${name} 但 p4 没有按它走，已经删掉，${byHand}。`
}
