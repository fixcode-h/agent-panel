import { existsSync } from 'node:fs'
import path from 'node:path'
import { DATA_FILES, readJson, writeJsonAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import { RETIRED_SKILL_MAP } from '../../shared/skill-guide.ts'
import { BUILTIN_SKILLS } from '../../shared/skills/catalog.ts'
import type { Migration } from './index.ts'

type Raw = Record<string, unknown>
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x)
/** 这个下线的技能名要不要换：数据目录里有同名的用户自己的技能时，设置说的是那一份，不动 */
type Skip = (name: string) => boolean

/** 这几个以前默认就会自动推：用户只改了条件、没动开关时，开关里看不出来（on 没写），要按当时的默认算 */
const PUSHED_BY_DEFAULT = new Set(['verification-before-completion', 'lua-architecture']) // 模块状态：常量，加载后不改
/** 一个技能最多几条条件（shared/skills/schema.ts 的 SkillOverride）：写超了整份钩子配置都读不出来 */
const WHEN_MAX = 20

/**
 * 钩子配置里按技能存的改动（config/hooks.json 的 skills）换到接替的技能名下：
 * - 「每个对话都带」：接替的也每个对话都带；
 * - 用户改过、还开着的推送条件：加进接替者现在的条件里，不是换掉——接替者自己的条件用户没说不要。
 *   接替者被用户关了自动推的不加，也不替他打开；
 * - 用户把旧技能的自动推关了：不带过去。关的是那一份，接替的正文多得多，跟着关掉等于把别的规矩也停了。
 * 没有接替者的直接删掉。返回换掉了哪些，没有旧名时是空的
 */
export function liftSkillOverrides(hooks: Raw, skip: Skip = () => false): string[] {
  const skills = hooks.skills
  if (!isObj(skills)) return []
  const olds = Object.keys(skills).filter((n) => n in RETIRED_SKILL_MAP && !skip(n))
  for (const old of olds) {
    const o = isObj(skills[old]) ? skills[old] : {}
    delete skills[old]
    const heir = RETIRED_SKILL_MAP[old]
    if (!heir) continue
    const next: Raw = isObj(skills[heir]) ? { ...skills[heir] } : {}
    if (o.always === true) next.always = true
    const added = Array.isArray(o.when) ? o.when : []
    const pushed = typeof o.on === 'boolean' ? o.on : PUSHED_BY_DEFAULT.has(old)
    if (pushed && added.length && next.on !== false) {
      const base = BUILTIN_SKILLS.find((s) => s.name === heir)
      const now = Array.isArray(next.when) ? next.when : (base?.when ?? [])
      const all = new Map([...now, ...added].map((w) => [JSON.stringify([w?.kind, w?.value]), w]))
      if (all.size > now.length) next.when = [...all.values()].slice(0, WHEN_MAX)
      // 接替者默认不自动推（grilling）：不打开，搬过来的条件不起作用
      if (!base?.autoPush) next.on = true
    }
    if (Object.keys(next).length) skills[heir] = next
  }
  return olds
}

/**
 * 给面板外 Agent 的技能索引里，用户取消勾选过的旧技能：只去掉旧名字，接替的照样列。
 * 接替的那几个以前就在同一张清单里，用户留着没取消；替他一起取消等于悄悄少给一份
 */
export function liftSkillsOff(doc: Raw, skip: Skip = () => false): string[] {
  const off = Array.isArray(doc.skillsOff) ? doc.skillsOff.filter((x): x is string => typeof x === 'string') : []
  const olds = off.filter((n) => n in RETIRED_SKILL_MAP && !skip(n))
  if (!olds.length) return []
  doc.skillsOff = off.filter((n) => !olds.includes(n))
  return olds
}

/** 项目设置里选的「项目结构技能」：通用的那份下线了、没有接替，选项里也没有它了，留着设置页会显示一个选不到的名字 */
export function dropStructureSkill(projects: unknown): number {
  let n = 0
  for (const p of Array.isArray(projects) ? projects.filter(isObj) : [])
    for (const v of Object.values(isObj(p.workflowParams) ? p.workflowParams : {}))
      if (isObj(v) && v.projectStructure === 'project-structure') {
        delete v.projectStructure
        n++
      }
  return n
}

/**
 * 2026-12-24 五个自带技能并进了别的技能（shared/skill-guide.ts 的 RETIRED_SKILL_MAP）：
 * 用户以前按旧名字设过的东西不搬的话，没有人再认旧名字，他的选择就悄悄失效了。
 * 角色、工作流里点的旧名字不在这里改：拼提示词时换（resolveSkills），用户改过的角色不去动它的内容。
 * 装到 Agent 目录里的副本动的是面板外的目录，在启动后的技能同步里换（server/skills/retired-installs.ts）
 */
export const retiredSkills: Migration = {
  version: 25,
  name: 'retired-skills',
  older: () => t('合并掉的技能上你设过的「每个对话都带」、推送条件和不列进索引：旧版本里按默认，要重新设'),
  async run(ctx) {
    const mine: Skip = (name) => existsSync(path.join(ctx.dataDir, 'user-skills', name, 'SKILL.md'))
    const edit = async (rel: string, lift: (data: unknown) => string | undefined) => {
      const file = path.join(ctx.dataDir, rel)
      const data = await readJson(file).catch(() => undefined)
      const done = data === undefined ? undefined : lift(data)
      if (!done) return
      await ctx.backup(file)
      await writeJsonAtomic(file, data)
      ctx.log(done)
    }
    await edit('config/hooks.json', (d) => {
      const got = isObj(d) ? liftSkillOverrides(d, mine) : []
      return got.length ? `技能设置换到接替的技能上：${got.join('、')}` : undefined
    })
    await edit('config/shared-doc.json', (d) => {
      const got = isObj(d) ? liftSkillsOff(d, mine) : []
      return got.length ? `不列进索引的名单里去掉下线的技能：${got.join('、')}` : undefined
    })
    await edit(DATA_FILES['projects.json'], (d) => {
      const got = dropStructureSkill(d)
      return got ? `${got} 处项目设置里选的 project-structure 去掉了（这个技能已经下线）` : undefined
    })
  },
}
