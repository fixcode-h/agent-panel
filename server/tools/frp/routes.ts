/**
 * 小工具「远程桌面（frp）」的接口（契约 shared/api-contract/tools.ts 的 frp*）。
 * 密码、Secret 只收不回；出错回 400 + 中文原因（页面原样显示）。
 */
import { Hono, type Context } from 'hono'
import { t } from '../../../shared/i18n.ts'
import { toolsContract as C } from '../../../shared/api-contract/tools.ts'
import type { FrpSshBody } from '../../../shared/tools/frp/schema.ts'
import { log } from '../../log.ts'
import { applyAliyunRules } from './aliyun.ts'
import { clearAliyunServers, listAliyunServers } from './aliyun-servers.ts'
import { connTest } from './conn-test.ts'
import { deployOrSync, syncPreview, testLogin } from './deploy.ts'
import { restartFrpc, stopFrpc } from './frpc.ts'
import { adoptServerToken, checkFrps, frpsAction } from './frps-status.ts'
import { ensureBinary } from './packages.ts'
import { rdpCheck } from './rdp-check.ts'
import { connectSsh, resolveAuth, revokePanelKey } from './ssh.ts'
import {
  cancelJob,
  clearJob,
  currentJob,
  frpc,
  overview,
  push,
  refreshAliyunCli,
  runJob,
  setFrpsStatus,
  step,
} from './state.ts'
import { applySave, loadConfig, newToken, patchConfig } from './store.ts'

const fail = (c: Context, e: unknown) => {
  const msg = (e as Error).message === 'busy' ? t('上一个部署 / 同步还没做完') : (e as Error).message || String(e)
  log.warn('frp', '操作失败', { path: c.req.path, error: msg })
  return c.json({ error: msg }, 400)
}

async function sshBody(c: Context): Promise<FrpSshBody> {
  const p = C.frpDeploy.body.safeParse(await c.req.json().catch(() => ({})))
  return p.success ? p.data : {}
}

/** 下载本机要用的两个包：frpc（本机平台）和 frps（服务器架构，没部署过按 amd64） */
function downloadPackages() {
  const steps = [
    { id: 'frpc', title: t('frpc（本机）') },
    { id: 'frps', title: t('frps（服务器）') },
  ]
  runJob('download', steps, async (signal) => {
    const c = await loadConfig()
    const hooks = (id: string) => ({
      signal,
      onPercent: (n: number) => step(id, { percent: n }, false),
      onSource: (label: string) => step(id, { detail: label }),
    })
    step('frpc', { state: 'run', percent: -1 })
    await ensureBinary('frpc', process.platform, process.arch, hooks('frpc'))
    step('frps', { state: 'run', percent: -1 })
    await ensureBinary('frps', 'linux', c.deployed.arch || 'x86_64', hooks('frps'))
  })
}

export function frpApi() {
  const app = new Hono()
  app.get(C.frp.path, async (c) => {
    refreshAliyunCli()
    return c.json(await overview())
  })
  app.get(C.frpcState.path, (c) => c.json({ state: frpc.state }))
  app.put(C.frpSave.path, async (c) => {
    const body = C.frpSave.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('配置格式不对') }, 400)
    try {
      const saved = await applySave(body.data)
      // 换了服务器（部署结果被清掉）：上一台的 frps 状态不再作数
      if (!saved.deployed.version) setFrpsStatus(null)
      // 换了 AccessKey：服务器列表按新账号重查
      if (body.data.aliyunSecret || body.data.clearAliyunSecret) clearAliyunServers()
      push()
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpTestLogin.path, async (c) => {
    try {
      const { password } = await sshBody(c)
      const r = await testLogin(password)
      push()
      // 登录得上就顺手把「服务器 frps」卡片也查新（推送回页面），不用再点一次刷新
      void checkFrps(password)
      return c.json(r)
    } catch (e) {
      return fail(c, e)
    }
  })
  for (const [ep, kind] of [
    [C.frpDeploy, 'deploy'],
    [C.frpSync, 'sync'],
  ] as const)
    app.post(ep.path, async (c) => {
      try {
        deployOrSync(kind, (await sshBody(c)).password)
        return c.json(await overview())
      } catch (e) {
        return fail(c, e)
      }
    })
  app.post(C.frpSyncPreview.path, async (c) => {
    try {
      return c.json(await syncPreview((await sshBody(c)).password))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpStart.path, async (c) => {
    await restartFrpc()
    return c.json(await overview())
  })
  app.post(C.frpStop.path, async (c) => {
    await stopFrpc()
    return c.json(await overview())
  })
  app.post(C.frpsStatus.path, async (c) => {
    try {
      return c.json(await checkFrps((await sshBody(c)).password))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpsAction.path, async (c) => {
    const body = C.frpsAction.body.safeParse(await c.req.json().catch(() => ({})))
    if (!body.success) return c.json({ error: t('参数不对') }, 400)
    try {
      return c.json(await frpsAction(body.data.action, body.data.password))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpsAdoptToken.path, async (c) => {
    try {
      return c.json(await adoptServerToken((await sshBody(c)).password))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpConnTest.path, async (c) => {
    try {
      return c.json({ steps: await connTest((await sshBody(c)).password) })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.get(C.frpRdpCheck.path, async (c) => c.json(await rdpCheck()))
  app.post(C.frpRegenToken.path, async (c) => {
    await newToken()
    push()
    return c.json(await overview())
  })
  app.post(C.frpForgetHostKey.path, async (c) => {
    await patchConfig((x) => (x.hostKey = ''))
    push()
    return c.json(await overview())
  })
  app.post(C.frpRevokeKey.path, async (c) => {
    try {
      const cfg = await loadConfig()
      const conn = await connectSsh(cfg, await resolveAuth(cfg, (await sshBody(c)).password))
      try {
        await revokePanelKey(conn)
      } finally {
        conn.client.end()
      }
      // 密钥撤了，以后每次输密码（用户可以再改成记住密码）
      await patchConfig((x) => (x.auth = 'askEveryTime'))
      push()
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpAliyunApply.path, async (c) => {
    try {
      const r = await applyAliyunRules()
      push()
      return c.json(r)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpAliyunServers.path, async (c) => {
    try {
      const body = C.frpAliyunServers.body.safeParse(await c.req.json().catch(() => ({})))
      return c.json(await listAliyunServers(!!(body.success && body.data.refresh)))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpDownload.path, async (c) => {
    try {
      downloadPackages()
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.frpClearJob.path, async (c) => {
    if (!currentJob()?.running) clearJob()
    return c.json(await overview())
  })
  app.post(C.frpCancelJob.path, async (c) => {
    await cancelJob()
    return c.json(await overview())
  })
  return app
}
