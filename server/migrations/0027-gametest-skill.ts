import { existsSync } from 'node:fs'
import path from 'node:path'
import { readJson, writeJsonAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

type Raw = Record<string, unknown>
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x)

/** 换名是一次性的事，两个名字和当时的默认条件写死在这里：以后插件清单再改，迁移的结果不跟着变 */
const OLD = 'ue-gametest-verify'
const HEIR = 'ue-gametest-authoring'
/** 旧技能清单里的默认条件：改 Lua、调 ue_lua 就推。合并后只在真的用 ue_gametest 时才推，这几条不是用户加的，不搬 */
const OLD_WHEN = [
  { kind: 'tool', value: 'ue_lua|ue_gametest' },
  { kind: 'edit', value: '**/*.lua' },
]
const HEIR_WHEN = [{ kind: 'tool', value: 'ue_gametest' }]
/** 一个技能最多几条条件（shared/skills/schema.ts 的 SkillOverride）：写超了整份钩子配置都读不出来 */
const WHEN_MAX = 20

const keyOf = (w: unknown) => (isObj(w) ? JSON.stringify([w.kind, w.value]) : JSON.stringify(w))

/**
 * 钩子配置里给旧技能设过的东西（config/hooks.json 的 skills）换到合并后的那份名下，返回动没动。规则和 0025 一样：
 * 「每个对话都带」照搬；用户自己加的推送条件加进接替者现在的条件里，接替者被关了的不加、不替他打开；
 * 关掉的不带过去，但留着旧名字的「关」——插件和面板各自更新，旧版插件里那个技能还在，删了它会又冒出来
 */
export function liftGametestSkill(hooks: Raw): boolean {
  const skills = hooks.skills
  if (!isObj(skills) || !isObj(skills[OLD])) return false
  const old = skills[OLD]
  const next: Raw = isObj(skills[HEIR]) ? { ...skills[HEIR] } : {}
  if (old.always === true) next.always = true
  const mine = new Set(OLD_WHEN.map(keyOf))
  const added = (Array.isArray(old.when) ? old.when : []).filter((w) => !mine.has(keyOf(w)))
  if (old.on !== false && added.length && next.on !== false) {
    const now: unknown[] = Array.isArray(next.when) ? next.when : HEIR_WHEN
    const all = new Map([...now, ...added].map((w) => [keyOf(w), w]))
    if (all.size > now.length) next.when = [...all.values()].slice(0, WHEN_MAX)
  }
  const off = old.on === false
  // 只剩一个「关」、也没有要搬的：上次已经换过了
  if (off && old.always !== true && !Array.isArray(old.when)) return false
  if (off) skills[OLD] = { on: false }
  else delete skills[OLD]
  if (Object.keys(next).length) skills[HEIR] = next
  return true
}

/**
 * 2026-12-24 UE 插件的 ue-gametest-verify 并进 ue-gametest-authoring（shared/skill-guide.ts 的 RETIRED_PLUGIN_SKILL_MAP）：
 * 用户按旧名字设过的「每个对话都带」和推送条件不搬的话，插件更新后就悄悄失效了
 */
export const gametestSkill: Migration = {
  version: 27,
  name: 'gametest-skill',
  older: () => t('GameTest 验证那个技能上你设过的「每个对话都带」和推送条件：旧版本里按默认，要重新设'),
  async run(ctx) {
    // 数据目录里有用户自己的同名技能：设置说的是那一份
    if (existsSync(path.join(ctx.dataDir, 'user-skills', OLD, 'SKILL.md'))) return
    const file = path.join(ctx.dataDir, 'config/hooks.json')
    const data = await readJson(file).catch(() => undefined)
    if (!isObj(data) || !liftGametestSkill(data)) return
    await ctx.backup(file)
    await writeJsonAtomic(file, data)
    ctx.log(`技能设置从 ${OLD} 换到 ${HEIR}`)
  },
}
