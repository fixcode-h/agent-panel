import { Settings } from '@shared/schema'
import { diffPatch, mergePatch, sameValue, type SettingsPatch } from '@shared/setting-fields/patch'
import { knownSecret, mapSecrets, maskSecret } from '@shared/setting-fields/secrets'
import { draftValue, toSettingsDraft, type SettingsDraft } from '@/components/settings/settings-value'

/**
 * 设置页的草稿怎么存、别处改了设置时怎么跟着变（纯逻辑，界面那一半在 use-settings-form.ts）。
 *
 * 保存只提交「上次存好的草稿」和「现在的草稿」的差；别处（另一个标签页、Agent、装完 CLI）改了设置时逐项看：
 * 别处改的、这里没动过的跟着变；这里正在改的留着，保存时覆盖过去（后写的生效）。
 */
export interface FormState {
  /** 服务端存着的 */
  server: Settings
  /** 上次存好时的草稿。不能拿 server 换算：文本框里的首尾空格、环境变量里的注释存的时候会去掉，换算回来就和用户敲的不一样 */
  mark: SettingsDraft
  /** 用户眼前的草稿 */
  cur: SettingsDraft
}

export function openForm(server: Settings): FormState {
  const mark = toSettingsDraft(server)
  return { server, mark, cur: mark }
}

/** 还没存的改动，没有时是空对象。数字项填错的不算改动，填对了才存 */
export const pendingPatch = (f: FormState): SettingsPatch =>
  diffPatch(draftValue(f.mark, f.server), draftValue(f.cur, f.server))

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * 一条条带 id 的列表（API 配置）按 id 逐条比，别的页面加的一条不会因为这里正在改另一条就丢了。
 * 键前面加 #：纯数字的键会被 JS 排到最前面，顺序就乱了
 */
function byId(v: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(v)) return
  const out = Object.fromEntries(v.map((x) => [isObj(x) && typeof x.id === 'string' ? `#${x.id}` : '', x]))
  return '' in out || Object.keys(out).length !== v.length ? undefined : out
}

/** 两边都有的那些先后一样；别处只是调了顺序（GitHub 来源）时不能逐条比，整个换掉才跟得上 */
const sameOrder = (a: object, b: object) =>
  sameValue(
    Object.keys(a).filter((k) => k in b),
    Object.keys(b).filter((k) => k in a),
  )

/** 别处把 from 改成了 to：上次存好的（mark）跟着变，现在的（cur）没动过才跟着变 */
function follow(from: unknown, to: unknown, mark: unknown, cur: unknown): [mark: unknown, cur: unknown] {
  if (sameValue(from, to)) return [mark, cur]
  if (isObj(from) && isObj(to) && isObj(mark) && isObj(cur)) {
    const [m, c] = [{ ...mark }, { ...cur }]
    const put = (o: Record<string, unknown>, k: string, v: unknown) => {
      if (v === undefined) delete o[k]
      else o[k] = v
    }
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const [x, y] = follow(from[k], to[k], mark[k], cur[k])
      put(m, k, x)
      put(c, k, y)
    }
    return [m, c]
  }
  const lists = [from, to, mark, cur].map(byId)
  if (lists.every((x) => x !== undefined) && sameOrder(lists[0], lists[1])) {
    const [m, c] = follow(lists[0], lists[1], lists[2], lists[3])
    return [Object.values(m as object), Object.values(c as object)]
  }
  return [to, sameValue(mark, cur) ? to : cur]
}

/**
 * 服务端回来的密钥只有末四位：这个窗口里刚填的那把还认得出，就接着显示填的原文。
 * 换成遮过的话，自动保存一回来输入框就变了，正在往后面敲的字会接在圆点后面；关掉设置再打开就只剩末四位
 */
const keepTyped = (server: Settings, typed: Settings): Settings =>
  mapSecrets(server, (v, at) => {
    const raw = knownSecret(typed, v, at)
    return raw && maskSecret(raw) === v ? raw : v
  })

/** 设置变成了 server（别处改的） */
export function adopt(f: FormState, next: Settings): FormState {
  if (f.server === next) return f
  const server = keepTyped(next, f.server)
  const [from, to] = [toSettingsDraft(f.server), toSettingsDraft(server)]
  if (sameValue(from, to)) return { ...f, server }
  const [mark, cur] = follow(from, to, f.mark, f.cur) as [SettingsDraft, SettingsDraft]
  return { server, mark, cur }
}

/** 存好了：交的是草稿 sent 换算出的 patch，服务端回的整份是 server（里面可能还有别处刚改的） */
export function saved(f: FormState, sent: SettingsDraft, patch: SettingsPatch, server: Settings): FormState {
  const mine = Settings.safeParse(mergePatch(f.server, patch))
  return adopt({ server: mine.success ? mine.data : server, mark: sent, cur: f.cur }, server)
}
