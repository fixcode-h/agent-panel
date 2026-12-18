/**
 * 切换技能的生效方式（见 shared/skills/activation.ts）。
 *
 * 技能都在面板手里（用户的在数据目录 user-skills/，自带的原地读随包的那份），切换只是记一笔：
 * 全局的每轮带给所有项目的对话，按项目的只给在项目能力里打开了它的项目带。
 * 各 CLI 自己目录里的同名技能面板不动（ADR 0104）；以前「部署」放进用户目录的自带技能副本，改成按项目时顺手清掉没改过的
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { libraryName } from '../../shared/library.ts'
import type { SkillActivationInput, SkillActivationResult } from '../../shared/skills/activation.ts'
import { allPluginEntries, entries, removeCopies } from '../bundled-skills.ts'
import { log } from '../log.ts'
import { isProjectSkill, panelSkillStore, setProjectSkill } from './config.ts'
import { refreshSharedDoc } from '../shared-doc/index.ts'

export async function setSkillActivation(input: SkillActivationInput): Promise<SkillActivationResult> {
  const { name, activation } = input
  if (!libraryName('skill', name)) throw new Error(t('名字只能用字母、数字、. _ -'))
  const toProject = activation === 'project'
  const out: SkillActivationResult = { name, activation, moved: [], removed: [], kept: [] }
  if (toProject === isProjectSkill(name)) return out
  const bundled = [...(await entries()), ...(await allPluginEntries())].filter((e) => e.name === name)
  const own = existsSync(path.join(panelSkillStore(), name, 'SKILL.md'))
  if (!bundled.length && !own) throw new Error(t('没有这个技能：{name}', { name }))
  await setProjectSkill(name, toProject)
  void refreshSharedDoc()
  if (toProject && bundled.length) {
    const r = await removeCopies(bundled.slice(0, 1))
    out.removed.push(...r.removed)
    out.kept.push(...r.kept)
  }
  log.info('skills', `技能「${name}」改成${toProject ? '按项目' : '全局'}`, {
    removed: out.removed.length,
    kept: out.kept.length,
  })
  return out
}
