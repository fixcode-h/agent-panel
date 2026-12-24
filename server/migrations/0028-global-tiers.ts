import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { liftTiers } from '../../shared/providers/lift.ts'
import { Settings, type Task } from '../../shared/schema.ts'
import { migrateRemovedClis, migrateSettingsDefaults } from '../../shared/settings.ts'
import { DATA_FILES, readJson, writeJsonAtomic } from '../store.ts'
import { pinFor } from '../tasks/pin-cli.ts'
import type { Migration, MigrationCtx } from './index.ts'
import { liftTaskFiles } from './lift-tasks.ts'

type Raw = Record<string, unknown>
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x)
const text = (x: unknown) => (typeof x === 'string' ? x : '')
const read = (ctx: MigrationCtx, name: string) =>
  readJson(path.join(ctx.dataDir, DATA_FILES[name])).catch(() => undefined) as Promise<unknown>

/**
 * 解析一份拿来算的设置，和程序读设置时一样先去掉早就不支持的 CLI、升级旧默认值；文件本身不动。
 * 解析不了的（手改坏了、缺字段）返回 undefined：抛错的话版本号停在这里，每次启动都失败，后面的迁移也永远跑不到
 */
function parse(raw: unknown): Settings | undefined {
  const copy = structuredClone(raw)
  migrateRemovedClis(copy)
  const p = Settings.safeParse(copy)
  if (p.success) migrateSettingsDefaults(p.data)
  return p.success ? p.data : undefined
}

/** 已有的对话钉在现在用的 CLI 上：没说要换的对话，升级后不能自己换到别家、开新会话 */
async function pinTasks(ctx: MigrationCtx, before: Settings, after: Settings) {
  const agents = await read(ctx, 'agents.json')
  const roles = new Map(
    (Array.isArray(agents) ? agents.filter(isObj) : []).map((a) => [
      text(a.id),
      { id: text(a.id), cli: text(a.cli), model: text(a.model), effort: text(a.effort) },
    ]),
  )
  // 父对话给子对话定的那一套记在父对话上，先收一遍
  const childRuns = new Map<string, NonNullable<Task['childRun']>>()
  await liftTaskFiles(ctx, (raw) => {
    const r = raw.childRun
    if (isObj(r)) childRuns.set(text(raw.id), { cli: text(r.cli), model: text(r.model), effort: text(r.effort) })
    return false
  })
  return liftTaskFiles(ctx, (raw) => {
    // 导入进来只能看的不会再跑，不用动
    if (raw.imported) return false
    const task = {
      mode: text(raw.mode) as Task['mode'],
      agentId: text(raw.agentId),
      cli: text(raw.cli),
      model: text(raw.model),
      effort: text(raw.effort),
      sessionCli: text(raw.sessionCli),
    }
    const cli = pinFor(task, roles.get(text(raw.agentId)), childRuns.get(text(raw.parentTaskId)), before, after)
    if (cli) raw.cli = cli
    return !!cli
  })
}

/**
 * 默认 CLI 绑着 API 的用户，把「哪家的哪个模型」搬成全局三档（算法和核对在 shared/providers/lift.ts）。
 * 用账号登录的、已经配过三档的、搬完和原来对不上的，什么都不写。
 * 先改对话再改设置，顺序不能反：反过来写完设置就断电的话，下次看到三档已经有了直接返回，老对话就没钉住
 */
export const globalTiers: Migration = {
  version: 28,
  name: 'global-tiers',
  older: () =>
    t(
      '设置里的三档模型和「哪家的哪个模型」这种选法：旧版本不认识，选过的角色和对话会换成接口的第一个模型或者报模型名不对，要重新选；换备用的顺序也要重新排',
    ),
  async run(ctx) {
    const raw = await read(ctx, 'settings.json')
    if (!isObj(raw)) return
    const before = parse(raw)
    const after = before && liftTiers(before)
    if (!before || !after) return
    const n = await pinTasks(ctx, before, after)
    // 只补这两处：原始文件里别的字段（这一版不认识的也在内）原样留着
    const named = new Map(after.apis.flatMap((a) => (a.cli ? [[a.id, a.cli] as const] : [])))
    const apis = (raw.apis as unknown[]).map((a) =>
      isObj(a) && named.has(text(a.id)) ? { ...a, cli: named.get(text(a.id)) } : a,
    )
    const file = path.join(ctx.dataDir, DATA_FILES['settings.json'])
    await ctx.backup(file)
    await writeJsonAtomic(file, { ...raw, apis, tiers: after.tiers }, false, 0o600)
    ctx.log(`默认 Agent 用的 API 搬成了全局三档${n ? `，${n} 个已有对话留在原来的 Agent 上` : ''}`)
  },
}
