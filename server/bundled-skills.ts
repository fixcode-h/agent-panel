import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  frontField,
  LIBRARY_FILE_MAX_BYTES,
  LIBRARY_FILE_MAX_KIB,
  libraryEntryPath,
  treeFromPaths,
  type BundledSkill,
  type LibraryEntryContent,
  type LibraryTree,
} from '../shared/library.ts'
import { t } from '../shared/i18n.ts'
import { portabilityOf } from '../shared/skills/portability.ts'
import { SKILL_TARGET } from '../shared/deploy.ts'
import { expandHome } from './cli/extras.ts'
import { log } from './log.ts'
import { pluginEnabled } from '../shared/plugins/index.ts'
import { isProjectSkill } from './skills/config.ts'
import { installedHash, recordInstalled, treeHash, untouchedHash } from './skills/installed-record.ts'
import { dataPath, readJson, writeJsonAtomic } from './store.ts'
import { moveToTrash } from './skills/trash.ts'
import { moveFromLegacyRoot } from './skills/store-move.ts'

/**
 * 面板自带的 Skill：仓库里的 skills/<分类>/<名字>/。
 * 统一装到面板数据目录的 bundled-skills/<名字>/（ADR 0083）：不再装进 ~/.agents/skills，那里 Codex、Pi、Command Code
 * 会自己全部读进去，启动时就看到所有技能。每轮只把角色自带的复制进这一轮的技能目录（server/skills/run-skills.ts），
 * 其余由面板按情境推正文（server/hooks/situational.ts）。以前装在 ~/.agents/skills 的副本第一次用到时搬过来（server/skills/store-move.ts）。
 * 分类只用于面板里展示。出包时整个目录由 esbuild 写进 server.mjs（同浏览器扩展：旧版的「版本更新」不会复制新目录）。
 */
declare const __BUNDLED_SKILLS__: Record<string, string> | undefined
const EMBEDDED = typeof __BUNDLED_SKILLS__ === 'object' ? __BUNDLED_SKILLS__ : undefined
const SOURCE = path.resolve(import.meta.dirname, '..', 'skills')
/**
 * 插件带的技能（ADR 0059）：装着的插件包里的 skills/<分类>/<名字>/，插件目录由 server/plugins 在加载插件时告诉这里。
 * 只有开着的插件的技能算自带技能
 */
let pluginSources: { id: string; dir: string; stamp: string }[] = [] // 模块状态：配置副本，重启时重读
export function setPluginSkillSources(list: { id: string; dir: string; stamp: string }[]) {
  pluginSources = list
}

export interface Entry {
  name: string
  category: string
  /** 插件带的技能：插件 id */
  plugin?: string
  /** 插件带的技能：技能在插件包里的目录（「/」菜单展开时读这里的 SKILL.md） */
  dir?: string
  /** 相对技能目录的路径 → 内容 */
  files: Map<string, Buffer>
}

let cache: Promise<Entry[]> | null = null // 模块状态：缓存，丢了重算
const pluginCache = new Map<string, Promise<Entry[]>>()

export async function readTree(dir: string, rel = ''): Promise<[string, Buffer][]> {
  const out: [string, Buffer][] = []
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await readTree(dir, r)))
    else if (e.isFile()) out.push([r, await readFile(path.join(dir, r))])
  }
  return out
}

/** 「<分类>/<名字>/<文件>」平铺的文件表整理成一个个技能（没有 SKILL.md 的不算） */
function group(all: [string, Buffer][], plugin?: string): Entry[] {
  const map = new Map<string, Entry>()
  for (const [rel, buf] of all) {
    const [category, name, ...rest] = rel.split('/')
    if (!name || !rest.length) continue
    const key = `${category}/${name}`
    const e = map.get(key) ?? { name, category, files: new Map(), ...(plugin && { plugin }) }
    e.files.set(rest.join('/'), buf)
    map.set(key, e)
  }
  return [...map.values()].filter((e) => e.files.has('SKILL.md'))
}

/** 核心自带的 Skill（skills/）：出包后用写进来的，开发时直接读仓库目录（改了马上生效，所以不缓存） */
async function coreEntries(): Promise<Entry[]> {
  const load = async () =>
    group(
      EMBEDDED
        ? Object.entries(EMBEDDED).map(([k, v]) => [k, Buffer.from(v, 'base64')])
        : existsSync(SOURCE)
          ? await readTree(SOURCE)
          : [],
    )
  if (!EMBEDDED) return load()
  return (cache ??= load())
}

/** 所有装着的插件（不论开没开）带的技能：关插件时要按它们认出本机装的副本。按安装时间缓存，重装、升级后重读 */
export async function allPluginEntries(): Promise<Entry[]> {
  const out: Entry[] = []
  for (const p of pluginSources) {
    const key = `${p.id}|${p.dir}|${p.stamp}`
    let got = pluginCache.get(key)
    if (!got) {
      got = readTree(path.join(p.dir, 'skills')).then((files) =>
        group(files, p.id).map((e) => ({ ...e, dir: path.join(p.dir, 'skills', e.category, e.name) })),
      )
      pluginCache.set(key, got)
    }
    out.push(...(await got))
  }
  return out
}

/** 所有自带 Skill = 核心的 + 开着的插件带的 */
export async function entries(): Promise<Entry[]> {
  const plugins = (await allPluginEntries()).filter((e) => e.plugin && pluginEnabled(e.plugin))
  return [...(await coreEntries()), ...plugins]
}

/** 自带 Skill 装在面板数据目录，各 CLI 共用这一份，每轮按需复制进这一轮的技能目录 */
export const bundledStore = () => dataPath('bundled-skills')
/** 以前装自带 Skill 的用户目录：各 CLI 自己会读，现在只剩「部署」往它的分类子目录里放（server/deploy.ts） */
export const legacySharedRoot = () => expandHome('~/.agents/skills')

/** 并入 project-testing 的「测试先行」和 writing-tests.md */
const OLD_TDD: Record<string, string> = {
  'SKILL.md': 'cff7f87a724f07dd28080fad53a6d89bda6b00c2746e1f4e0cc37a92c0f5db37',
  'testing-anti-patterns.md': 'bde453bc258f06543987477c837939afaa774ea2acbd9f308d702fc452bc4283',
}
/** 太宽泛、几乎不起作用而下线；扩展点和配置化并入 coding-standards，UE 部分并入 ue-project-structure */
const OLD_ARCH: Record<string, string> = {
  'SKILL.md': 'c7a4298b74518422ede6a4517ccd5779a6989f1871fcbbdcaae06782f13932fb',
  'references/api-and-contracts.md': '8fb1db267e1281fd50e68a1d022d65dd8e322f96cfe307017c8f1ec240a14765',
  'references/architecture-fit-and-complexity.md': 'fb6a3f5fab4a565dcdc3075ef4117cfce197be32cbfd4fa88cbe9db8d7d04b12',
  'references/caching.md': 'c55a5f2dc80366e552cbe76de10d70561ea424ab61a9ccff59d26c80b7f1ed25',
  'references/concurrency-and-async.md': 'b1a22405b797fb710eaf38cbaaf09c8c5ae12a65d1cfd8fbe55b5e3dc83f3b80',
  'references/csharp-dotnet-architecture.md': 'b7693942779377aabd5435c467e92ecc3a5d370473247612d93e01ee6b62b936',
  'references/evolution-and-migration.md': '1241a4181dec33159dedca28227e8e3fdc5f778226a4a7372382a6b13c29203a',
  'references/extensibility.md': 'cfb08d709935a5917409ac33e92f9e8ded4f7899883d433b51e37d2c92d61768',
  'references/lua-architecture.md': '9dc93ac75eee788fd7403516e97aa972ba74bbba42692b7d8f8a7551b89a0e7b',
  'references/lua-host-integration.md': '1c4b31fe46e338a7e255b059890cddb6bd9af9c04a0853167deeeeb59bf94e9e',
  'references/modules-and-dependencies.md': '57067e92abcfea909afabc5b4c617bfbf74d5b799fff48dd4694747c34634656',
  'references/observability.md': 'ebc22153591401e0825f5b9ca9bb99a74c791776ae38aad030a2c1110506966c',
  'references/performance.md': 'b5d326bb3899b3d55662036d2cc82ff478c06e2ca62f174591789f8733bbf47b',
  'references/persistence-and-consistency.md': 'c0c314358282fe9b126c6b07778570bcc72c53e4987cce8bb9d1c1f33b62054d',
  'references/reliability-and-errors.md': '90f790077c89411424b20b0bcc86dd7e0e1d2cdc49e24e6cb84c7389446ea4ef',
  'references/runtime-data-projection-and-configuration.md':
    '8138aff98e18c1a996434f8a15045c0bf306ca5d7552a0a3d3e0c3fac25e7dba',
  'references/security-boundaries.md': 'bcab446c03814af3903f9990fe322600618168ca3400d5752a9a3ea63b7216c1',
  'references/state-lifecycle-and-ownership.md': 'a83208ed1aae126fa6f6958106c6ea352c74417921d534c33166d7ea3bed4861',
  'references/testing-and-fitness-functions.md': 'ddd4a0e856b6fb7c169a465713e5f1e676c597a63ab6c1fd78b343d2d11e0667',
  'references/unreal-engine-architecture.md': '2f82045afb17a0742fd5c92b8919c244247d028a8e30ec48fab8bc273ec8648b',
}

/**
 * 已经下线的自带 Skill：目录名 → 旧版每个文件的 sha256。
 * 内容并入 project-vcs 之后，旧副本留着会让 CLI 同时看到两个入口，所以要清掉；
 * 但只删「和当初装进去的完全一致」的，用户改过或自己加过文件的保留（那是用户的内容，不是我们的）。
 */
export const RETIRED_BUNDLED: Record<string, Record<string, string>> = {
  // 并入了 project-vcs 的 SKILL.md
  'project-workflow': { 'SKILL.md': '655553a35f95821c6d41f40f16b109498815e8970da7f1650264bed3346263c8' },
  // 并入了 project-vcs 的 git.md
  'git-workflow': { 'SKILL.md': 'fa0f1af17e25d6d73019ebb78502769c51d9c10a1972ac461c73ef4ff76049bf' },
  // 并入了 project-vcs 的 p4.md 和 templates/task.p4change.md
  'p4-workflow': {
    'SKILL.md': '219b4d0fd8865eb8090937c8da7d7a9fbd04495047ad23c8d07f8b9168f71bab',
    'templates/task.p4change.md': 'a41e477fb24cda426533c1cd14d267f99a7a7f42fb926286a67c0b328146ed26',
  },
  // 下面两个是部署到「分类/名字」目录的（设置 → 部署）。UE 编译改由父对话申请执行，资源锁和编译排队交给面板
  'ue/ue-multi-agent-coordination': {
    'SKILL.md': '12cfcf5a1f554b11e11ebd37de04befee5c3dd7895f8f74ada486c694c70585e',
  },
  // Lua 只做语法检查，不编译成 .luac，不再单独带一份编译技能
  'ue/lua-luac-compiler': {
    'SKILL.md': '5ff4623b346db832f5142bb4534321c8ce6548f4686db0569e62f6e965732c49',
    'scripts/check_lua_syntax.py': '23376e1d476162a1ad8bed2c4c2814dda03e98fc317c927489d85e9a91a22acc',
  },
  // 运行 Agent 时补装的是平铺目录，设置 → 部署装的是「分类/名字」，两处都清
  'test-driven-development': OLD_TDD,
  'coding/test-driven-development': OLD_TDD,
  'software-architecture-design': OLD_ARCH,
  'coding/software-architecture-design': OLD_ARCH,
}

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

/**
 * 清掉下线的自带 Skill 的旧副本，返回删掉的目录名。
 * 判定不看目录名就删：目录里每个文件都要和记录的旧版一致、且没有多出来的文件，才认定是当初装进去的那份。
 */
export async function retireBundled(root = bundledStore(), retired = RETIRED_BUNDLED) {
  const removed: string[] = []
  for (const [name, files] of Object.entries(retired)) {
    const dir = path.join(root, name)
    if (!existsSync(path.join(dir, 'SKILL.md'))) continue
    const found = await readTree(dir)
    const same = found.length === Object.keys(files).length && found.every(([rel, buf]) => files[rel] === sha256(buf))
    if (!same) {
      log.info('skills', `保留改过的已下线 Skill：${name}`)
      continue
    }
    await rm(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

export async function statusIn(e: Entry, root: string): Promise<BundledSkill['status'][string]> {
  const dir = path.join(root, e.name)
  if (!existsSync(path.join(dir, 'SKILL.md'))) return 'missing'
  for (const [rel, buf] of e.files) {
    const cur = await readFile(path.join(dir, rel)).catch(() => null)
    if (!cur || !cur.equals(buf)) return 'changed'
  }
  return 'same'
}

/**
 * 一个自带 Skill 的文件结构（SKILL.md 以外的文件）：详情页要能列出它带哪些文件。
 * 条目全都来自内存里的 e.files，不读磁盘：自带技能在仓库 skills/ 下，跟装到数据目录的那份无关。
 */
export function treeOf(e: Entry): LibraryTree {
  return treeFromPaths(
    [...e.files].filter(([rel]) => rel !== 'SKILL.md').map(([rel, buf]) => ({ path: rel, size: buf.length })),
  )
}

/**
 * 读自带 Skill 里的一个文件（只读）：内容来自内置的那份，不读用户目录。
 * 详情页要看主文件和附件都走这里，和用户技能的 LibraryEntryContent 同一形状（写接口没有对应项）。
 * path 传空表示 SKILL.md 本身。
 */
export async function readBundledEntry(name: string, raw: string): Promise<LibraryEntryContent> {
  const e = (await entries()).find((x) => x.name === name)
  if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name }))
  const rel = raw.trim() ? libraryEntryPath(raw) : 'SKILL.md'
  const buf = e.files.get(rel)
  if (!buf) throw new Error(t('没有这个文件'))
  if (buf.length > LIBRARY_FILE_MAX_BYTES) throw new Error(t('文件太大，最多 {kb} KB', { kb: LIBRARY_FILE_MAX_KIB }))
  const meta = { path: rel, exists: true, size: buf.length }
  // 判定和用户技能一致：带 \0 字节的就是二进制，只给大小不给内容
  return buf.includes(0) ? { ...meta, binary: true, content: '' } : { ...meta, content: buf.toString('utf8') }
}

export async function listBundled(): Promise<BundledSkill[]> {
  await moveFromLegacyRoot(await entries())
  const root = bundledStore()
  const out: BundledSkill[] = []
  for (const e of await entries()) {
    const text = e.files.get('SKILL.md')!.toString('utf8')
    const tree = treeOf(e)
    out.push({
      name: e.name,
      category: e.category,
      description: frontField(text, 'description'),
      files: tree.entries.filter((x) => x.type === 'file').length,
      tree,
      dir: path.join(root, e.name).replaceAll('\\', '/'),
      status: { shared: await statusIn(e, root) },
      ...(e.plugin && { plugin: e.plugin }),
      activation: isProjectSkill(e.name) ? 'project' : 'global',
      portability: portabilityOf(text),
    })
  }
  return out.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
}

export async function writeSkill(e: Entry, root: string) {
  const dir = path.join(root, e.name)
  for (const [rel, buf] of e.files) {
    const file = path.join(dir, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buf)
    // 脚本要能直接执行（出包后文件权限丢了，按扩展名补上）
    if (/\.(sh|py|cjs|mjs)$/.test(rel)) await chmod(file, 0o755).catch(() => {})
  }
}

/** 「设置 → 部署」放这个技能的目录：~/.agents/skills/<分类>（「自带 Skill」页装的是数据目录 bundled-skills/<名字>） */
export const deployedRoot = (e: Entry) => path.join(expandHome(SKILL_TARGET), e.category)

/**
 * 同一个自带技能有两份：「自带 Skill」页装的和「部署」放的。用户在一处点了更新（覆盖），
 * 另一处装过、也和这一版不同的那份一起换成这一版，两处的提示点一起消（用户要求）。
 * 另一处没装的不顺手装上；和这一版一样的不动。返回换没换
 */
export async function refreshCopy(e: Entry, root: string): Promise<boolean> {
  if ((await statusIn(e, root)) !== 'changed') return false
  await rm(path.join(root, e.name), { recursive: true, force: true })
  await writeSkill(e, root)
  await rememberInstalled(e, root)
  return true
}

/** 装到面板数据目录；已经装了的只有 overwrite 时才覆盖（用户可能改过）。clis 只为接口兼容保留 */
export async function installBundled(names: string[], _clis: string[], overwrite: boolean) {
  const all = await entries()
  await moveFromLegacyRoot(all)
  const root = bundledStore()
  const done: string[] = []
  const skipped: string[] = []
  for (const name of names) {
    const e = all.find((x) => x.name === name)
    if (!e) throw new Error(t('没有自带的 Skill「{name}」', { name }))
    // 按项目的技能不进用户目录（每轮只给打开了它的项目带上），装了就又对所有项目生效了
    if (isProjectSkill(name)) {
      skipped.push(name)
      continue
    }
    // 点了更新（覆盖）：「部署」那份装过又旧了的一起换掉，不然部署那边的提示点还亮着
    if (overwrite && (await refreshCopy(e, deployedRoot(e)))) done.push(name)
    const s = await statusIn(e, root)
    if (s === 'same' || (s === 'changed' && !overwrite)) {
      if (!done.includes(name)) skipped.push(name)
      continue
    }
    await writeSkill(e, root)
    await rememberInstalled(e, root)
    if (!done.includes(name)) done.push(name)
  }
  return { done, skipped }
}

/** 记下面板装进 root 的这一份（server/skills/installed-record.ts）：只记数据目录那份，「部署」的分类目录不管 */
async function rememberInstalled(e: Entry, root: string) {
  if (root !== bundledStore()) return
  await recordInstalled(e.name, treeHash(await readTree(path.join(root, e.name))))
}

/**
 * 已装的自带技能跟上新版：副本和面板当初装进去的一模一样（没人改过）就换成这一版；和这一版一样的顺手记下来，
 * 下次更新就能自动换。用户改过的、没有记录的不动（「自带 Skill」页照旧亮提示点，用户点更新才换）。返回换了的名字
 */
export async function refreshUntouched(list: Entry[], root = bundledStore()) {
  const updated: string[] = []
  for (const e of list) {
    if (isProjectSkill(e.name)) continue
    const s = await statusIn(e, root)
    if (s === 'missing') continue
    if (s === 'same') {
      if (!installedHash(e.name)) await rememberInstalled(e, root)
      continue
    }
    if (!untouchedHash(e.name, treeHash(await readTree(path.join(root, e.name))))) continue
    await rm(path.join(root, e.name), { recursive: true, force: true })
    await writeSkill(e, root)
    await rememberInstalled(e, root)
    updated.push(e.name)
  }
  if (updated.length) log.info('skills', `自带 Skill 跟上新版（副本没被改过）：${updated.join('、')}`)
  return updated
}

/**
 * 自带和插件技能自动装、总是最新（用户定 2026-12-06）：数据目录 bundled-skills/ 里没有的装上，和这一版不同的换成这一版。
 * 这一份是只读的（详情页写着「随面板版本提供，只读」）；以前被改过的，换之前整份挪进回收站（trash/bundled-skills/），
 * 并记下名字给界面提示一次（bundledEditedNotice）。按项目的技能不装（每轮只给打开了它的项目带上）。
 * 同一组技能（entries() 没变）一个进程里只同步一次：每轮启动都调，不用每次比一遍文件
 */
let synced: { key: string; done: Promise<string[]> } | null = null // 模块状态：运行时，同一组技能只同步一次

/** 测试用：下次 syncBundled 重新比一遍 */
export function resetBundledSync() {
  synced = null
}

export function syncBundled(): Promise<string[]> {
  return entries().then((all) => {
    // 技能那一组的标识：核心技能随面板版本不变（换版本要重启），插件的看装着的版本戳和开没开
    const key = [
      ...pluginSources.filter((p) => pluginEnabled(p.id)).map((p) => `${p.id}@${p.stamp}`),
      ...all.map((e) => e.name),
    ].join('|')
    if (synced?.key === key) return synced.done
    const done = doSync(all).catch((err) => {
      log.warn('skills', `同步自带 Skill 失败：${(err as Error).message}`)
      synced = null
      return [] as string[]
    })
    synced = { key, done }
    return done
  })
}

async function doSync(all: Entry[]) {
  const root = bundledStore()
  // 以前装在 ~/.agents/skills 的副本搬过来（只搬一次）
  await moveFromLegacyRoot(all)
  // 先清下线的旧技能：它们的内容已经并进 project-vcs，留着会让 CLI 看到两个入口
  await retireBundled(root)
  const changed: string[] = []
  const edited: string[] = []
  for (const e of all) {
    if (isProjectSkill(e.name)) continue
    const s = await statusIn(e, root)
    if (s === 'same') {
      if (installedHash(e.name) !== treeHash(e.files)) await rememberInstalled(e, root)
      continue
    }
    const dir = path.join(root, e.name)
    if (s === 'changed') {
      // 没人动过的旧版直接换；改过的整份挪进回收站再换，内容能找回来
      if (!untouchedHash(e.name, treeHash(await readTree(dir)))) {
        await moveToTrash(dir, 'bundled-skills')
        edited.push(e.name)
      } else await rm(dir, { recursive: true, force: true })
    }
    await writeSkill(e, root)
    await rememberInstalled(e, root)
    changed.push(e.name)
  }
  if (edited.length) await noteEdited(edited)
  if (changed.length) log.info('skills', `自带 Skill 已是最新：${changed.join('、')}`, { edited })
  return changed
}

const EDITED = () => dataPath('config/bundled-skills-edited.json')

/** 记下这次被换掉的改过的副本，界面提示一次（读了就清） */
async function noteEdited(names: string[]) {
  const cur = ((await readJson(EDITED())) as { names?: string[] } | undefined)?.names ?? []
  await writeJsonAtomic(EDITED(), { names: [...new Set([...cur, ...names])], at: new Date().toISOString() })
}

/** 取走「改过的自带技能已换成最新版」的提示（只给一次） */
export async function takeEditedNotice(): Promise<string[]> {
  const names = ((await readJson(EDITED())) as { names?: string[] } | undefined)?.names ?? []
  if (names.length) await rm(EDITED(), { force: true })
  return names
}

/**
 * 执行前补齐 Agent 要用的自带 Skill：现在所有自带技能都自动装、总是最新（syncBundled），names 只为接口兼容保留。
 * 失败只记日志，不影响执行（CLI 找不到 Skill 时会按自己的方式做）。返回这次新装或换掉的
 */
export async function ensureBundled(_names: string[] = []) {
  return syncBundled()
}

/**
 * 关掉插件（或启动时插件关着）：清掉它的技能在用户目录里的副本，「自带 Skill」页装的和「部署」放的两处都清。
 * 只删和插件里那份一模一样的（目录里每个文件都一致、没有多出来的文件）；用户改过的保留，返回保留的名字
 */
export async function removePluginSkills(pluginId: string) {
  return removeCopies((await allPluginEntries()).filter((x) => x.plugin === pluginId))
}

/**
 * 清掉这些自带技能在用户目录里的副本（「自带 Skill」页装的和「部署」放的两处）：插件关掉时、技能改成按项目时用。
 * 只删和自带的一模一样的，用户改过的保留，返回保留的名字
 */
export async function removeCopies(list: Entry[]) {
  const removed: string[] = []
  const kept: string[] = []
  for (const e of list) {
    for (const root of [bundledStore(), deployedRoot(e)]) {
      const dir = path.join(root, e.name)
      if (!existsSync(path.join(dir, 'SKILL.md'))) continue
      const found = await readTree(dir)
      const same = found.length === e.files.size && found.every(([rel, buf]) => e.files.get(rel)?.equals(buf))
      if (!same) {
        if (!kept.includes(e.name)) kept.push(e.name)
        continue
      }
      await rm(dir, { recursive: true, force: true })
      if (!removed.includes(e.name)) removed.push(e.name)
    }
  }
  return { removed, kept }
}
