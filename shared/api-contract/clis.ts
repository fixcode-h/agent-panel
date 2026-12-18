/**
 * 本机各个 CLI 的接口契约（写法见 ./define.ts；服务端 server/clis 的 /clis/*、/shells）：
 * 检测、安装和卸载、查新版本、读模型和额度、用户加的 CLI 配置、CLI 自己的命令 / Skill / 扩展包。
 * 取消安装在 ./cli-install.ts
 */
import { z } from 'zod'
import type { InstalledPackage } from '../cli-spec.ts'
import type { CliInstallJob, CliLimits, CliModels, CliSkill, CliStatus, CliUpdate, SlashCommand } from '../schema.ts'
import type { ShellReport } from '../shells.ts'
import { endpoint, shaped } from './define.ts'

const StatusShape = z.looseObject({ id: z.string(), name: z.string(), enabled: z.boolean(), installed: z.boolean() })
const JobShape = z.looseObject({
  id: z.string(),
  cli: z.string(),
  action: z.enum(['install', 'uninstall']),
  status: z.enum(['running', 'done', 'failed']),
})
const Job = shaped<CliInstallJob>(JobShape)
const PackageShape = z.looseObject({ source: z.string(), target: z.string() })

/** 用户加的 CLI 配置：原文（页面拿去注册）、读不进来的原因、所在目录 */
export const UserClis = z.object({ specs: z.array(z.unknown()), errors: z.array(z.string()), dir: z.string() })
export type UserClis = z.infer<typeof UserClis>

export const clisContract = {
  /** 这台机器上能用的命令行 Shell；查询参数 fresh=1 重新检测 */
  shells: endpoint({
    method: 'GET',
    path: '/shells',
    res: shaped<ShellReport>(z.looseObject({ platform: z.string(), shells: z.array(z.looseObject({})) })),
  }),
  /** 查询参数 refresh=1：重新检测，不用上次的结果 */
  list: endpoint({ method: 'GET', path: '/clis', res: shaped<CliStatus[]>(z.array(StatusShape)) }),
  /** action 是 install / uninstall：马上返回作业，进度经 job 取 */
  action: endpoint({ method: 'POST', path: '/clis/:id/:action', body: z.object({}), res: Job }),
  job: endpoint({ method: 'GET', path: '/clis/jobs/:jobId', res: Job }),
  jobs: endpoint({ method: 'GET', path: '/clis/jobs', res: shaped<CliInstallJob[]>(z.array(JobShape)) }),
  /** 已装版本和最新版本；查询参数 refresh=1 重新查 */
  update: endpoint({
    method: 'GET',
    path: '/clis/:id/update',
    res: shaped<CliUpdate>(z.looseObject({ available: z.boolean() })),
  }),
  /** 查询参数 refresh、auth（account / api）、api、protocol：按哪种登录方式读 */
  models: endpoint({
    method: 'GET',
    path: '/clis/:id/models',
    res: shaped<CliModels>(
      z.looseObject({
        source: z.enum(['cli', 'builtin']),
        models: z.array(z.looseObject({ id: z.string(), label: z.string() })),
        efforts: z.array(z.string()),
      }),
    ),
  }),
  /** 账号额度；读不到时是 null */
  limits: endpoint({
    method: 'GET',
    path: '/clis/:id/limits',
    res: shaped<CliLimits | null>(z.looseObject({ windows: z.array(z.looseObject({})), at: z.string() }).nullish()),
  }),
  specs: endpoint({ method: 'GET', path: '/clis/specs', res: UserClis }),
  reloadSpecs: endpoint({ method: 'POST', path: '/clis/specs/reload', body: z.object({}), res: UserClis }),
  revealSpecs: endpoint({
    method: 'POST',
    path: '/clis/specs/reveal',
    body: z.object({}),
    res: z.object({ ok: z.boolean(), dir: z.string() }),
  }),
  /** 输入框里「/」能用的命令；查询参数 projectId */
  commands: endpoint({
    method: 'GET',
    path: '/clis/:id/commands',
    res: shaped<SlashCommand[]>(z.array(z.looseObject({ name: z.string(), kind: z.enum(['command', 'skill']) }))),
  }),
  /** 查询参数 projectId、own=1（只要 CLI 自己的，不含共用目录里的） */
  skills: endpoint({
    method: 'GET',
    path: '/clis/:id/skills',
    res: shaped<CliSkill[]>(z.array(z.looseObject({ name: z.string(), path: z.string(), enabled: z.boolean() }))),
  }),
  /** CLI 自己的扩展包（定义里的 packages） */
  packages: endpoint({
    method: 'GET',
    path: '/clis/:id/packages',
    res: shaped<InstalledPackage[]>(z.array(PackageShape)),
  }),
  packageAction: endpoint({
    method: 'POST',
    path: '/clis/:id/packages',
    body: z.object({ action: z.enum(['install', 'remove', 'update', 'updateAll']), source: z.string() }),
    res: shaped<{ ok: boolean; output: string; packages: InstalledPackage[] }>(
      z.looseObject({ ok: z.boolean(), output: z.string(), packages: z.array(PackageShape) }),
    ),
  }),
}
