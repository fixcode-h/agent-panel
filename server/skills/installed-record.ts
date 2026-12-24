/**
 * 面板往数据目录 bundled-skills/ 装自带技能时记下装进去的那份长什么样（每个技能一条：目录里全部文件的指纹），
 * 存在 config/bundled-skills-installed.json。
 *
 * 为什么：自带技能更新后，已装的副本以前只能在「自带 Skill」页手动点更新，因为分不清「旧版」和「用户改过」（2026-11-26
 * 用户改了 lua-code-style 的日志标签规则，本机副本还是旧的）。有了这条记录，副本和面板当初装进去的一模一样就是没人动过，
 * 可以直接换成新版；对不上（用户改过）的照旧不动，等用户自己点更新。
 * 这条记录出现之前装的副本没有记录，第一次还要手动更新一次（或者它恰好和这一版一样，就从这里开始记）
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { dataPath, onReset, writeJsonAtomic } from '../store.ts'

const FILE = () => dataPath('config/bundled-skills-installed.json')
const InstalledRecord = z.record(z.string(), z.string())

let cache: Record<string, string> | null = null // 模块状态：配置副本，改的时候和磁盘一起更新，重启时重读

function load(): Record<string, string> {
  if (cache) return cache
  let raw: unknown = {}
  try {
    raw = JSON.parse(readFileSync(FILE(), 'utf8'))
  } catch {
    // 没有文件（还没记过）或者坏了：当全都没记过，最多是这次不自动更新
  }
  const p = InstalledRecord.safeParse(raw)
  cache = p.success ? p.data : {}
  return cache
}

/** 一个技能目录的指纹：按相对路径排序后，路径和内容一起算 sha256；多一个、少一个文件都会变 */
export function treeHash(files: Iterable<[string, Buffer]>) {
  const h = createHash('sha256')
  for (const [rel, buf] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    h.update(rel).update('\0').update(createHash('sha256').update(buf).digest('hex')).update('\n')
  }
  return h.digest('hex')
}

/** 面板装进去的那份的指纹；没记过为空串 */
export const installedHash = (name: string) => load()[name] ?? ''

/**
 * 发布过的旧版指纹：这条记录出现之前装的副本没有记录，本来要用户手动更新一次。入口大改过的技能（ADR 0083 把
 * systematic-debugging、project-documentation 的细节挪进子文件，入口不超过 8000 字）把发布过的几版登记在这里，
 * 副本和其中一版一模一样就当没人改过，照样自动换成新版，「整理 Agent 目录」也不会把它当成用户改过的。
 *
 * 2026-12-24 技能瘦身把全部入口重写了一遍，每个技能登记这几版（新的在前）：装到 Agent 的样子（不带面板补充 panel.md，
 * 面板只往外装这种），再是 2026-12-16 复制到数据目录的最后一版（整份原样），更早登记过的接在后面
 */
const RELEASED_HASHES: Record<string, string[]> = {
  'systematic-debugging': [
    '6f94713f8b7572dc105e54ad5cfbf1f82f851039912977c3262f3002a9d5212e',
    '8553827b7cacadbe877b72e07e9c36d9f2edfdb12c1b31461936cde68e21e269',
    '8cfb7210657fddb21259cd46b0e9ed8fe61ae4ca3810773f3f96c568d5a76fd6',
    '6b98145d07e12cbc621995e2ca5a254fd530d2d1756207b4611e43b43210c62e',
    'e22535a5bf1dff912aad7994252ce4cdfc950b489d472ae75d76e43e0533f81e',
    '267ab85fbd6fb52fed00f8b167d794b543a514f4c55051a3a369e902cb078abd',
  ],
  // 2026-12-05 加了类定义、注释、模块与生命周期几节，换行和防御的示例压短
  'lua-code-style': [
    '6fde565901f00ed6066e00fcb20810e43b59495fb20bed07ea6ab07db3012d98',
    '61fc214f7d52a47b5c9608160c370b82985ec237e67a5d050f7289730d9c73a2',
    'ce21445631b1c8adc2b9524a232e41f287808b98ba15d3d24419bf224a1f90ea',
    '61a515fad9b726c0f9f39ebdc8cf6714040894e3de5f51843d3a1310f0a94dba',
    '4aa06cca76715d51ae55de7a43cba9aa66784fc7a850ee331a01f57306593135',
  ],
  'project-documentation': [
    '9a996310900208766b768cafbf43d0e79e07be946fcfafe8113e70d03c513650',
    'ef6db817316dbfc59f32d7d7369270e619d0b11b81d53ff9fadf78b82ff20187',
    '7d5923395fd728228d11d5a8e946ea137348b6d7ef2405d153b65c008fe8745d',
    '48db9a05281fe47afccb50f0a5500034c921d9b00647cd77c84194a4c237cbc1',
    '383f4fe851de1935ffae9dbf7fb633848c7ac8550a1ddbc56fab7290fc55728b',
  ],
  'project-vcs': [
    'd29e6ff38e5b39275657e3c3ca2bcf7a58ebec9f03ae00def09f24c4775e0bad',
    '50c84adefd36e263527702079aefc3609ba7ec839a66cc2650f4ed7483e069f9',
    'a16a651f0c2d268eeb5debf3b7dabb028f2528928962f8a3e14b67335871de0f',
    'c70d52e372f646e8a1f7f72b4d530b50b0e0921dfe9be8f6b4e58cdb43664b1b',
  ],
  'project-testing': [
    '6aa9e737374d430e9996d3a497b5a91e7ae224baf594d1a1f63822ff57f624be',
    '609ca47db185d7f686dba1cc1d8d1ee0c23bbf7536959319177fea2e7c362722',
  ],
  grilling: [
    '019518b8bf382c0ef968cdf1e1e487aa684c1ba7408fd5a41ab15b5747e61b58',
    'd1b8098d9cfa8b4ba769a1dae4709eb5c01a2968816652bc82cf0fa1eaae20b2',
  ],
  openspec: [
    'ad34c449b63c3a555db5af0be9307cfae36921d32eb537ccdaabe08af28f1d86',
    'eddfbdc0d5c95bf8c9cdc6cfcda469bdec960f90641df4a63f0d40b870462a31',
    'e321126e82758fdc7e0cd462ad3c9bb7af17adc7c89df6abc1d62af540c9b94b',
  ],
  'coding-standards': ['d1f7691bcb11585c1812affb8d8fdaa0ada7e14bd43f76c7a44f0d8400c61f15'],
  'ts-architecture': ['c6ec670c13f38d78834b68376d44658a6016998540b285f70d18d1c4747b0d11'],
  'cpp-code-style': [
    'b2d5deefad25a1ef4628c1fedc0bd30783766375d0e795fcb2102c66c6203b0c',
    'c49a1ffa24fe65d9613814e1abf893db33ea549c7c8c058749f716f3b0fcb496',
  ],
  'ue-cpp-architecture': [
    '44fdda49c4e3aa4921e689072b38b4b737d4f5867ad4cc10e4c8f59fb109eab9',
    'cf52a7db72297c5739c66296545e247c98bfb182546121ded7717a9b2e4a98af',
  ],
  'ue-project-structure': [
    '95006c85ec3cb8e73d349c160f74b49d7de9b2a6ae8a2188fdab936e6167e926',
    '4d514eec9407a3e2820d69e56802b7d2a1827a613298037df12915133960a084',
    '96dc20f450f47cd6b967cd090a86bcb0bac391f42286fda31e2876c3d25a8cc3',
  ],
}

/** 这份副本（指纹）是面板装进去后没人动过的：和安装记录一样，或者是登记过的发布版 */
export const untouchedHash = (name: string, hash: string) =>
  (!!installedHash(name) && installedHash(name) === hash) || !!RELEASED_HASHES[name]?.includes(hash)

export async function recordInstalled(name: string, hash: string) {
  const cur = load()
  if (cur[name] === hash) return
  const next = { ...cur, [name]: hash }
  await writeJsonAtomic(FILE(), next)
  cache = next
}

/** 数据整份换掉（导入、还原备份）后丢掉缓存；测试换数据目录后也用它 */
export function resetInstalledRecordCache() {
  cache = null
}
onReset(resetInstalledRecordCache)
