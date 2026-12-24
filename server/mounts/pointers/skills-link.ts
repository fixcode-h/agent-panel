/** 技能目录里放一个链接，指到挂载目录的 skills/：一个链接带进来所有技能，改勾选不用再动它 */
import { MOUNT_NAME } from '../../../shared/mounts/pointer-schema.ts'
import { linkTarget, linkState } from '../edit/link.ts'
import { placePath, type Pointer } from './types.ts'

export const skillsLink: Pointer<'skills-link'> = {
  // 一个技能都没有时不放：指着一个空目录没有用，还多一处要解释的东西
  wants: ({ dir, skills }, p) =>
    skills.length ? [{ kind: 'link', file: `${placePath(p.dir)}/${MOUNT_NAME}`, target: `${dir}/skills` }] : [],
  async strays(_def, p) {
    const file = `${placePath(p.dir)}/${MOUNT_NAME}`
    // 同名但不是指向挂载目录的（用户自己起的 agent-panel 技能）不认
    const now = await linkTarget(file)
    if (!now || (await linkState(file, '')) !== 'panel') return []
    return [{ kind: 'link', file, target: now.to.replaceAll('\\', '/'), mode: now.mode }]
  },
}
