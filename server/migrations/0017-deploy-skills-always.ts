import path from 'node:path'
import { readJson, writeJsonAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 「说明与技能」不再往 ~/.agents/skills 放技能（ADR 0100，用户 2026-12-06）：以前在那里勾过的技能，
 * 改成「Agent 工具 → 技能」的「每个对话都带」（hooks.json 的 skills.<名字>.always），面板里的对话照样都带上；
 * 部署配置里的 skills 清空。以前放进 ~/.agents/skills/<分类>/ 的副本由「整理 Agent 目录」让用户确认后移走。
 * 重复跑时 skills 已经空了，不动
 */
export function liftDeploySkills(deploy: Record<string, unknown>, hooks: Record<string, unknown>): string[] {
  const picked = Array.isArray(deploy.skills) ? deploy.skills.filter((x): x is string => typeof x === 'string') : []
  if (!picked.length) return []
  const skills = (hooks.skills && typeof hooks.skills === 'object' ? hooks.skills : {}) as Record<
    string,
    Record<string, unknown>
  >
  for (const n of picked) skills[n] = { ...(skills[n] ?? {}), always: true }
  hooks.skills = skills
  deploy.skills = []
  return picked
}

export const deploySkillsAlways: Migration = {
  version: 17,
  name: 'deploy-skills-always',
  older: () => t('「每个对话都带」的技能：旧版本不带，要重新勾'),
  async run(ctx) {
    const deployFile = path.join(ctx.dataDir, 'config', 'deploy.json')
    const hooksFile = path.join(ctx.dataDir, 'config', 'hooks.json')
    const deploy = (await readJson(deployFile).catch(() => undefined)) as Record<string, unknown> | undefined
    if (!deploy || typeof deploy !== 'object' || !Array.isArray(deploy.skills) || !deploy.skills.length) return
    const hooks = ((await readJson(hooksFile).catch(() => undefined)) ?? {}) as Record<string, unknown>
    await ctx.backup(deployFile)
    await ctx.backup(hooksFile)
    const moved = liftDeploySkills(deploy, hooks)
    await writeJsonAtomic(hooksFile, hooks)
    await writeJsonAtomic(deployFile, deploy)
    ctx.log(`部署里勾的 ${moved.length} 个技能改成「每个对话都带」：${moved.join('、')}`)
  },
}
