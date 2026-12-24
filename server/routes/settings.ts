import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { getCli } from '../../shared/clis.ts'
import { Settings } from '../../shared/schema.ts'
import { canPatch, mergePatch, SettingsPatch } from '../../shared/setting-fields/patch.ts'
import { syncCliAuths } from '../accounts.ts'
import { grantCookie } from '../auth.ts'
import { setPresenceReclaimPolicy } from '../presence.ts'
import { SecretLost } from '../secrets/fields.ts'
import { pageSettings, secretFiller } from '../secrets/settings.ts'
import { getSettings, updateSettings } from '../settings.ts'
import { currentShell } from '../shells.ts'

/** 回收策略跟着设置走：宽限、总开关；启动时和保存后各应用一次，不用重启服务 */
export const applyPresenceReclaim = (s: Settings) =>
  setPresenceReclaimPolicy({
    enabled: s.reclaimIdleCli,
    graceMs: s.presenceGraceMinutes * 60_000,
  })

/** 表里不认得的 CLI 不存（CLI 定义被删了、以前的 CLI）；值是 null 的是去掉这一条，留着 */
const knownClis = (patch: Record<string, unknown>) =>
  patch.clis && typeof patch.clis === 'object'
    ? { ...patch, clis: Object.fromEntries(Object.entries(patch.clis).filter(([id, v]) => v === null || getCli(id))) }
    : patch

/** 存好之后要跟着动的（启动时才有的东西，由 server/index.ts 接上） */
type OnSaved = (prev: Settings, saved: Settings) => void

/** 合进最新的一份、按整份校验、遮过的密钥换回原文、落盘；不合法时什么都不存 */
async function save(c: Context, patch: Record<string, unknown>, onSaved?: OnSaved) {
  const fill = await secretFiller(patch)
  const done = await updateSettings((cur) => fill(cur, Settings.parse(mergePatch(cur, knownClis(patch))))).catch(
    (e) => {
      if (e instanceof z.ZodError) return z.prettifyError(e)
      if (e instanceof SecretLost) return e.message
      throw e
    },
  )
  if (typeof done === 'string') return c.json({ error: done }, 400)
  const { prev, saved } = done
  // 打开访问令牌的是这个浏览器：给它发 Cookie，免得刚打开就把自己关在外面
  if (saved.requireToken) grantCookie(c)
  applyPresenceReclaim(saved)
  onSaved?.(prev, saved)
  // 命令行环境：工具说明里写的「命令在哪执行」跟着换
  void currentShell().catch(() => {})
  // API / 账号方式或 API 配置变了：立即写进 CLI 自己的配置，不用等到下一次执行
  await syncCliAuths(prev, saved)
  return c.json(pageSettings(saved))
}

/** 全局设置（`/api/settings`）。合并规则见 shared/setting-fields/patch.ts，契约在 shared/api-contract/catalog.ts */
export function settingsApi(onSaved?: OnSaved) {
  const api = new Hono()
  api.get('/', async (c) => c.json(pageSettings(await getSettings())))
  api.patch('/', async (c) => {
    const p = SettingsPatch.safeParse(await c.req.json())
    return p.success ? save(c, p.data, onSaved) : c.json({ error: z.prettifyError(p.error) }, 400)
  })
  // 整份提交的旧写法：更新前就开着的页面、测试脚本还在用。照样按合并存（没带的不动），
  // 不能从这里改的（插件的开关、迁移版本）和不认得的旧字段忽略，不然旧页面一保存就报错
  api.put('/', async (c) => {
    const body = z.record(z.string(), z.unknown()).safeParse(await c.req.json())
    if (!body.success) return c.json({ error: z.prettifyError(body.error) }, 400)
    return save(c, Object.fromEntries(Object.entries(body.data).filter(([k]) => canPatch(k))), onSaved)
  })
  return api
}
