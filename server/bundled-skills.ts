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
import { PANEL_FILE, withPanelPart } from '../shared/skills/panel-part.ts'
import { portabilityOf } from '../shared/skills/portability.ts'
import { SKILL_TARGET } from '../shared/deploy.ts'
import { expandHome } from './cli/extras.ts'
import { log } from './log.ts'
import { pluginEnabled } from '../shared/plugins/index.ts'
import { isProjectSkill } from './skills/config.ts'
import { dataPath } from './store.ts'
import { ensureResources, resourceRoots } from './paths/resources.ts'

/**
 * 面板自带的 Skill：仓库里的 skills/<分类>/<名字>/。
 * 随包发布、原地只读（用户 2026-12-16）：出包后解在 <安装目录>/resources/<版本>/skills/（server/paths/resources.ts），
 * 从源码运行时直接读仓库目录；不再往数据目录复制一份，更不装进 ~/.agents/skills 这类 Agent 自己的目录
 * （那里 Codex、Pi、Command Code 会自己全部读进去，用户在面板外用 CLI 时也会看到）。
 * 每轮只把角色自带的复制进这一轮的技能目录（server/skills/run-skills.ts），其余由面板按情境推正文（server/hooks/situational.ts）。
 * 分类只用于面板里展示。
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
  /** 技能所在的目录：核心的在随包内容里（或仓库的 skills/），插件的在插件包里。只读，正文、子文件都从这里读 */
  dir: string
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
function group(all: [string, Buffer][], root: string, plugin?: string): Entry[] {
  const map = new Map<string, Entry>()
  for (const [rel, buf] of all) {
    const [category, name, ...rest] = rel.split('/')
    if (!name || !rest.length) continue
    const key = `${category}/${name}`
    const e = map.get(key) ?? {
      name,
      category,
      dir: path.join(root, category, name),
      files: new Map(),
      ...(plugin && { plugin }),
    }
    e.files.set(rest.join('/'), buf)
    map.set(key, e)
  }
  return [...map.values()].filter((e) => e.files.has('SKILL.md'))
}

/** 随包的技能文件（「<分类>/<名字>/<文件>」→ 内容）：只有 SKILL.md 那一层以下的才算 */
const embeddedFiles = () => new Map(Object.entries(EMBEDDED ?? {}).map(([k, v]) => [k, Buffer.from(v, 'base64')]))

/** 核心自带的 Skill（skills/）：出包后先解到随包内容目录再原地读，开发时直接读仓库目录（改了马上生效，所以不缓存） */
async function coreEntries(): Promise<Entry[]> {
  if (!EMBEDDED) return existsSync(SOURCE) ? group(await readTree(SOURCE), SOURCE) : []
  return (cache ??= ensureResources('skills', embeddedFiles)
    .then((root) => group([...embeddedFiles()], root))
    .catch((err) => {
      // 安装目录和数据目录的缓存都写不了：技能内容还在内存里，每轮带技能照常（从内存写进这一轮的目录），
      // 只是按路径读子文件读不到。不缓存这次的结果，下次再试
      log.warn('skills', `随包的技能没能解到磁盘：${(err as Error).message}`)
      cache = null
      return group([...embeddedFiles()], path.join(resourceRoots()[0]!, 'unavailable'))
    }))
}

/** 所有装着的插件（不论开没开）带的技能：关插件时要按它们认出本机装的副本。按安装时间缓存，重装、升级后重读 */
export async function allPluginEntries(): Promise<Entry[]> {
  const out: Entry[] = []
  for (const p of pluginSources) {
    const key = `${p.id}|${p.dir}|${p.stamp}`
    let got = pluginCache.get(key)
    if (!got) {
      got = readTree(path.join(p.dir, 'skills')).then((files) => group(files, path.join(p.dir, 'skills'), p.id))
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

/** 以前（2026-12-16 之前）自带 Skill 复制到的数据目录：现在原地读随包的那份，这里只剩清理用（server/skills/old-store.ts） */
export const oldBundledStore = () => dataPath('bundled-skills')
/** 更早装自带 Skill 的用户目录：各 CLI 自己会读。面板不再往里放，只认以前放的旧副本、和角色点名的用户自己的同名技能 */
export const legacySharedRoot = () => expandHome('~/.agents/skills')

/** 一个技能目录的样子：相对路径 → 文件内容的 sha256 */
type Tree = Record<string, string>

/** 并入 project-testing 的「测试先行」和 writing-tests.md */
const OLD_TDD: Tree = {
  'SKILL.md': 'cff7f87a724f07dd28080fad53a6d89bda6b00c2746e1f4e0cc37a92c0f5db37',
  'testing-anti-patterns.md': 'bde453bc258f06543987477c837939afaa774ea2acbd9f308d702fc452bc4283',
}
/** 太宽泛、几乎不起作用而下线；扩展点和配置化并入 coding-standards，UE 部分并入 ue 的几个技能 */
const OLD_ARCH: Tree = {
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
 * 2026-12-24 合并技能时下线的五个（接替谁见 shared/skill-guide.ts 的 RETIRED_SKILL_MAP）。发布过不止一版的每版各记一份，新的在前，
 * 记到最低升级起点 v0.29.150（2026-11-25）为止：更早的升不上来。2026-12-18 起有面板补充的记的是不带 panel.md 的样子（装到外面的就是这样）
 */
const OLD_VERIFICATION: Tree[] = [
  { 'SKILL.md': 'a7b591fa57b3095463ac9819df6234dfba02c322545b59b7614c3acde2d54564' },
  { 'SKILL.md': 'f45ff4b56ca966c7c820f9d2c4640af42c6541268a510ea241908937b9a9f514' },
]
const OLD_BRAINSTORMING: Tree[] = [
  { 'SKILL.md': '2fdab6987ca0e4c6cfce14d6757e175f2c290b4aa0ace3df2fb5d7d8f37a1d91' },
  { 'SKILL.md': 'c167847eff930b19d086219a38ee99f0c4c5dfeb4d89526b065f1c61d99abab2' },
  { 'SKILL.md': '0144625ada25d13016b5ce93f9d27b21ff68893b22bb70e1c645d6d078a5924a' },
]
/** 四个模板一直没变过，只有入口改过 */
const TASK_RECORDS_TEMPLATES: Tree = {
  'templates/acceptance.md': '06315362d7a8600860cd94ace34cdc36056b10ccc56d03517b62f979ff93ad5e',
  'templates/design.md': '36500049027721e80ae24193c0b477601ea5b4d7edd0dec34830de87db708124',
  'templates/handoff.md': 'd27c2adde4ffff7408a71ceeb06f8ece9e4e2f46308cbfd3e547313a84deae59',
  'templates/tasks.md': 'ad98b51c55d7978a2035488e6380bc3acb408b6338e4af1de23e4f803debe43e',
}
const OLD_TASK_RECORDS: Tree[] = [
  { 'SKILL.md': '025abda189ff03f36d0444e0f82beda1946aafaaa53be2807e8e5ebcd8d829ad', ...TASK_RECORDS_TEMPLATES },
  { 'SKILL.md': '17565f6b6015d61956b37fee0aad5f1f0ae4516c0973da73e56a0f626841ade4', ...TASK_RECORDS_TEMPLATES },
]
const OLD_LUA_ARCH: Tree[] = [
  { 'SKILL.md': 'c0886b727d5d8a2295213d5f390f878cd1bee57c2417b6ed5a090588b62fbc29' },
  { 'SKILL.md': '2e4b70eb7315833dbada8a04feac5218e85cbb710d1784b3b92e7c96bb587f34' },
  { 'SKILL.md': '3f6f3e45b6d5fcf8be9694e6169f2a9fa2c54241e6b30deef371eda98409af48' },
]
const OLD_PROJECT_STRUCTURE: Tree[] = [
  { 'SKILL.md': 'c1738d75bd5df95df6a2a5defbec5e0dfd941fc1d501932c4fe0c7fadc467761' },
  { 'SKILL.md': 'c13d18475441b3487f501323c0aee6299797c00ace5502df405c792cd3ae0bb1' },
  { 'SKILL.md': 'a4ad5129d039499fefbcfb673f42585054437953f73fa2e50a6e02e290c4c92e' },
  { 'SKILL.md': 'ead9e22ae288f0082867d6aa0a73ba7cf48c9f4a1f141ad4b5eb82644d2b1a51' },
  { 'SKILL.md': 'bb2da1693e1a617104efe7df1f646c63d5826e21830a99af5cb2cafbeb092907' },
]

/**
 * 已经下线的自带 Skill：目录名 → 旧版每个文件的 sha256，发布过几版的写成数组。
 * 内容并入别的技能之后，旧副本留着会让 CLI 同时看到两个入口，所以要清掉；
 * 但只删「和当初装进去的某一版完全一致」的，用户改过或自己加过文件的保留（那是用户的内容，不是我们的）。
 */
export const RETIRED_BUNDLED: Record<string, Tree | Tree[]> = {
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
  'verification-before-completion': OLD_VERIFICATION,
  'coding/verification-before-completion': OLD_VERIFICATION,
  brainstorming: OLD_BRAINSTORMING,
  'workflow/brainstorming': OLD_BRAINSTORMING,
  'task-records': OLD_TASK_RECORDS,
  'workflow/task-records': OLD_TASK_RECORDS,
  'lua-architecture': OLD_LUA_ARCH,
  'ue/lua-architecture': OLD_LUA_ARCH,
  'project-structure': OLD_PROJECT_STRUCTURE,
  'project/project-structure': OLD_PROJECT_STRUCTURE,
}

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

/** 这个目录是不是下线技能的某一版、没人改过：每个文件都要和记录的一致、且没有多出来的文件，不只看目录名 */
export async function isRetiredCopy(dir: string, versions: Tree | Tree[]) {
  const found = await readTree(dir)
  return [versions]
    .flat()
    .some((v) => found.length === Object.keys(v).length && found.every(([rel, buf]) => v[rel] === sha256(buf)))
}

/** 清掉下线的自带 Skill 的旧副本，返回删掉的目录名；用户改过的留着 */
export async function retireBundled(root: string, retired = RETIRED_BUNDLED) {
  const removed: string[] = []
  for (const [name, versions] of Object.entries(retired)) {
    const dir = path.join(root, name)
    if (!existsSync(path.join(dir, 'SKILL.md'))) continue
    if (!(await isRetiredCopy(dir, versions))) {
      log.info('skills', `保留改过的已下线 Skill：${name}`)
      continue
    }
    await rm(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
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
      dir: e.dir.replaceAll('\\', '/'),
      // 原地读随包的那份，没有「装没装、新不新」了；字段留着给旧页面
      status: { shared: 'same' },
      ...(e.plugin && { plugin: e.plugin }),
      activation: isProjectSkill(e.name) ? 'project' : 'global',
      portability: portabilityOf(text),
    })
  }
  return out.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
}

/**
 * 把技能放进这一轮的技能目录（面板启动的 Agent 读）：面板补充 panel.md 并进 SKILL.md，不单独放
 */
export async function writeSkill(e: Entry, root: string) {
  const dir = path.join(root, e.name)
  const panel = e.files.get(PANEL_FILE)?.toString('utf8')
  for (const [rel, raw] of e.files) {
    if (rel === PANEL_FILE) continue
    const buf = rel === 'SKILL.md' && panel ? Buffer.from(withPanelPart(raw.toString('utf8'), panel), 'utf8') : raw
    const file = path.join(dir, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buf)
    // 脚本要能直接执行（出包后文件权限丢了，按扩展名补上）
    if (/\.(sh|py|cjs|mjs)$/.test(rel)) await chmod(file, 0o755).catch(() => {})
  }
}

/** 以前「设置 → 部署」放这个技能的目录：~/.agents/skills/<分类> */
export const deployedRoot = (e: Entry) => path.join(expandHome(SKILL_TARGET), e.category)

/**
 * 关掉插件（或启动时插件关着）：清掉它的技能以前被「部署」放进用户目录的副本（面板里用的那份在插件包里，不用清）。
 * 只删和插件里那份一模一样的（目录里每个文件都一致、没有多出来的文件）；用户改过的保留，返回保留的名字
 */
export async function removePluginSkills(pluginId: string) {
  return removeCopies((await allPluginEntries()).filter((x) => x.plugin === pluginId))
}

/**
 * 清掉这些自带技能以前被「部署」放进用户目录（~/.agents/skills/<分类>/）的副本：插件关掉时、技能改成按项目时用。
 * 只删和自带的一模一样的，用户改过的保留，返回保留的名字
 */
export async function removeCopies(list: Entry[]) {
  const removed: string[] = []
  const kept: string[] = []
  for (const e of list) {
    for (const root of [deployedRoot(e)]) {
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
