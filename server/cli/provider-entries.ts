/**
 * CLI 配置文件里按供应商名字写的条目：Pi 的模型表、Command Code 的 providers.json（CLI 定义 auth.api.edits 里带 {provider} 的键）。
 *
 * 几个对话会同时让同一个 CLI 走不同的供应商，这些条目不再是「现在选着的那一家」，而是「设置里有的每一家各一条」：
 * - 运行时只加、只改自己那一条，用账号跑的那一轮也不删（别的对话可能正用着）
 * - 供应商从设置里删掉、改了名，才在存设置时清掉它那一条
 * - 同一个文件的读改写排队，两个对话同时启动不会用各自读到的旧内容互相盖掉
 */
import { apiProvider, isLegacyPanelKey, type ApiConfig, type CliAuth, type JsonEdit } from '../../shared/accounts.ts'
import { uniqueProvider } from '../../shared/providers/route.ts'

type Apis = ApiConfig[]

/** 一处放供应商条目的地方：文件（配置里的写法）和条目上一级的键 */
export interface EntryBox {
  file: string
  at: string
}

const SLOT = '.{provider}'
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 这个 CLI 把供应商条目写在哪；只用环境变量和参数带的（Claude Code、Codex）为空 */
export const entryBoxes = (auth: CliAuth | undefined): EntryBox[] =>
  (auth?.api?.edits ?? []).flatMap((e) =>
    Object.keys(e.set)
      .filter((k) => k.endsWith(SLOT))
      .map((k) => ({ file: e.file, at: k.slice(0, -SLOT.length) })),
  )

/**
 * 设置里这些供应商在 CLI 配置里会用到的名字，每家两个都算：这一轮点名走它时用的（重名的带 id，见 uniqueProvider），
 * 和 CLI 自己的设置里绑着它时用的
 */
export function providerNames(apis: Apis, fallback: string): Set<string> {
  return new Set(apis.flatMap((a) => [apiProvider(a, fallback), uniqueProvider(apis, a, fallback)]))
}

/**
 * 用账号跑的那一轮要做的清理：供应商条目不动，其余照旧（清以前写进 CLI 配置的密钥）。
 * 写死名字的旧条目（providers.agentpanel）现在没有哪家叫这个名字时才清
 */
export function accountRunEdits(auth: CliAuth, apis: Apis): JsonEdit[] {
  const spec = auth.api!
  const boxes = entryBoxes(auth)
  const names = providerNames(apis, spec.defaultProvider)
  return spec.accountEdits.map((e) => {
    const mine = boxes.filter((b) => b.file === e.file).map((b) => `${b.at}.`)
    const unset = e.unset.filter((k) => {
      const at = mine.find((x) => k.startsWith(x))
      return !at || (!k.endsWith(SLOT) && !names.has(k.slice(at.length)))
    })
    return { ...e, unset }
  })
}

/** 只清这一家自己的条目：它的接口地址清空了，不能让 CLI 继续用旧地址 */
export const ownEntryEdits = (auth: CliAuth): JsonEdit[] =>
  entryBoxes(auth).map((b) => ({ file: b.file, format: 'json', set: {}, merge: false, unset: [b.at + SLOT] }))

/** 存设置后不再属于任何一家的名字：供应商删掉了，或者改了名 */
export function goneProviders(prev: Apis, next: Apis, fallback: string): string[] {
  const left = providerNames(next, fallback)
  return [...providerNames(prev, fallback)].filter((name) => !left.has(name))
}

/**
 * 从读出来的配置里删掉这几个名字的条目，只删面板写的：密钥是面板变量的引用，或者就是设置里存过的那几把（旧版本写过明文）。
 * Command Code 的 providers.json 也是用户自己会改的文件，碰巧同名、不是面板写的不能删。返回有没有改动
 */
export function dropEntries(data: unknown, at: string, names: string[], keys: string[]): boolean {
  let box: unknown = data
  for (const part of at.split('.')) box = isObj(box) ? box[part] : undefined
  if (!isObj(box)) return false
  let changed = false
  for (const name of names) {
    const entry = box[name]
    if (!isObj(entry)) continue
    if (!Object.values(entry).some((v) => isLegacyPanelKey(v) || (typeof v === 'string' && !!v && keys.includes(v))))
      continue
    delete box[name]
    changed = true
  }
  return changed
}

const tails = new Map<string, Promise<unknown>>() // 模块状态：排队，按配置文件一条队

/** 占住这几个文件再做；几个文件一次登记完，不会两边各占一个互相等 */
export function queued<T>(files: string[], fn: () => Promise<T>): Promise<T> {
  const mine = [...new Set(files)]
  const run = Promise.all(mine.map((f) => tails.get(f))).then(fn)
  const tail = run.catch(() => {})
  for (const f of mine) tails.set(f, tail)
  void tail.then(() => {
    for (const f of mine) if (tails.get(f) === tail) tails.delete(f)
  })
  return run
}
