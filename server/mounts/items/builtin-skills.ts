/**
 * 面板自带的和开着的插件带的技能（ADR 0113）：自带的看技能目录登记的 mount（shared/skills/catalog.ts），
 * 插件的看清单的 mount.skills。没写的不对外，挂载页不列；设成「按项目」的只给打开了它的项目，挂到全局分不出项目，也不列
 */
import { t } from '../../../shared/i18n.ts'
import { knownCategory } from '../../../shared/mounts/categories.ts'
import { skillItemId, toolItemId } from '../../../shared/mounts/items.ts'
import type { MountMetaInput } from '../../../shared/mounts/meta.ts'
import { pluginById } from '../../../shared/plugins/index.ts'
import { BUILTIN_SKILLS } from '../../../shared/skills/catalog.ts'
import { entries, type Entry } from '../../bundled-skills.ts'
import { isProjectSkill } from '../../skills/config.ts'
import { outsideCopy, portabilityOfFiles } from '../../skills/outside-copy.ts'
import type { MountEntry, MountSource } from './source.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

type Meta = Omit<MountMetaInput, 'desc'> & { text: string }

function metaOf(e: Entry): Meta | undefined {
  if (!e.plugin) {
    const m = BUILTIN_SKILLS.find((s) => s.name === e.name)?.mount
    return m && { ...m, text: m.desc() }
  }
  const m = pluginById(e.plugin)?.mount.skills[e.name]
  // 插件的说明写中文原文，英文在它自己的 locales/en.json（装上时并进了总词典）
  return m && { ...m, text: m.desc ? t(m.desc) : '' }
}

function toEntry(e: Entry, m: Meta): MountEntry {
  const requires = e.plugin ? (m.requires ?? []).map((id) => toolItemId(e.plugin!, id)) : []
  return {
    item: {
      id: skillItemId(e.name),
      kind: 'skill',
      category: knownCategory(m.category),
      name: e.name,
      desc: m.text,
      source: e.plugin ? 'plugin' : 'builtin',
      ...(e.plugin && { from: t(pluginById(e.plugin)?.name ?? e.plugin) }),
      recommend: !!m.recommend,
      ...(m.unlessNative && { unlessNative: m.unlessNative }),
      requires,
      // 清单里没写要哪组工具、正文却离不开插件的工具：挂出去只会让它调一个不存在的工具
      ...(!requires.length && portabilityOfFiles(e.files).level === 'needs-tools' && { blocked: 'needs-tools' }),
      path: `${slash(e.dir)}/SKILL.md`,
    },
    files: async () => outsideCopy(e.files),
  }
}

export const bundledSkillSource: MountSource = {
  id: 'bundled-skills',
  async entries() {
    // 自带的按技能目录登记的顺序排，不按磁盘上的目录名
    const order = new Map(BUILTIN_SKILLS.map((s, i) => [s.name, i]))
    const all = (await entries()).filter((e) => !isProjectSkill(e.name))
    all.sort((a, b) => (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999))
    return all.flatMap((e) => {
      const m = metaOf(e)
      return m ? [toEntry(e, m)] : []
    })
  },
}
