/**
 * 命令在哪跑的规则的 HTTP 接口（契约在 shared/api-contract/command-rules.ts）
 */
import { Hono } from 'hono'
import { commandRulesContract as C } from '../../shared/api-contract/command-rules.ts'
import { t } from '../../shared/i18n.ts'
import { forgetCommandRule, listCommandRules, pinCommandRule } from './store.ts'

export function commandRulesApi() {
  const app = new Hono()
  const list = (id: string) => ({ rules: listCommandRules(id) })
  app.get(C.list.path, (c) => c.json(list(c.req.param('id'))))
  app.put(C.pin.path, async (c) => {
    const body = C.pin.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('要写命令和在哪跑') }, 400)
    if (!pinCommandRule(c.req.param('id'), body.data.key, body.data.pin))
      return c.json({ error: t('认不出这条命令的名字：几秒就跑完的命令（读文件、查找、git 本地操作）不用定') }, 400)
    return c.json(list(c.req.param('id')))
  })
  app.post(C.forget.path, async (c) => {
    const body = C.forget.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('要写命令') }, 400)
    forgetCommandRule(c.req.param('id'), body.data.key)
    return c.json(list(c.req.param('id')))
  })
  return app
}
