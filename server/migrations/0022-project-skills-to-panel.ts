import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 「按项目」的用户技能并进面板的用户技能库（ADR 0104 三期，用户 2026-12-16：我的技能归面板存）。
 * 以前改成按项目时，技能从各 CLI 的用户目录挪进 project-skills/<CLI>/<名字>/，按 CLI 分开；
 * 现在面板的用户技能不分 CLI，统一在 user-skills/<名字>/。生效方式（config/skill-activation.json）按名字记，不用动。
 * 几个 CLI 下有同名的：先到的占名字，后面的叫「<名字>-<CLI>」（内容可能不一样，不能丢；它们没有记成按项目，会变成全局，日志里写明）
 */
export const projectSkillsToPanel: Migration = {
  version: 22,
  name: 'project-skills-to-panel',
  older: () => t('改成按项目生效的技能：旧版本在原来的位置找不到，用不了'),
  async run(ctx) {
    const from = path.join(ctx.dataDir, 'project-skills')
    if (!existsSync(from)) return
    const to = path.join(ctx.dataDir, 'user-skills')
    await mkdir(to, { recursive: true })
    for (const cli of (await readdir(from).catch(() => [])).sort()) {
      for (const name of await readdir(path.join(from, cli)).catch(() => [])) {
        const src = path.join(from, cli, name)
        let dst = path.join(to, name)
        if (existsSync(dst)) {
          dst = path.join(to, `${name}-${cli}`)
          // 上次跑到一半已经搬过这一份：不再搬第二遍
          if (existsSync(dst)) continue
          ctx.log(`技能「${name}」在几个 Agent 下都有，${cli} 的那份改叫「${name}-${cli}」，对所有项目生效`)
        }
        try {
          await rename(src, dst)
        } catch {
          // 跨盘或被占用：复制过去再删
          await cp(src, dst, { recursive: true, verbatimSymlinks: true })
          await rm(src, { recursive: true, force: true })
        }
      }
    }
    await rm(from, { recursive: true, force: true })
    ctx.log('按项目的技能并进了面板的技能库 user-skills/')
  },
}
