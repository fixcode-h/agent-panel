/**
 * 小工具「百度网盘下载」的接口（契约 shared/api-contract/tools.ts 的 pan*）。
 * 出错回 400 + 中文原因（页面原样显示）；分享链接、提取码、授权地址都不写进日志。
 */
import { Hono, type Context } from 'hono'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { toolsContract as C } from '../../../shared/api-contract/tools.ts'
import { parseShareInput, validPwd } from '../../../shared/tools/baidu-pan/link.ts'
import { PanCliError, hasMore, readFiles, relRemote } from '../../../shared/tools/baidu-pan/output.ts'
import type { PanJob } from '../../../shared/tools/baidu-pan/schema.ts'
import { log } from '../../log.ts'
import { revealItem } from '../../open.ts'
import { defaultDownloadDir } from '../gh-download.ts'
import { bdpan, installCli } from './cli.ts'
import { addJob, cancelJob, clearEnded, findJob, kick, removeJob, retryJob, startNow } from './queue.ts'
import { checkAccount, currentAccount, login, logout, overview, push, setAccount } from './state.ts'
import { panState, savePanState } from './store.ts'

const PAGE = 100

const fail = (c: Context, e: unknown) => {
  // 用着用着授权失效：账号卡片跟着变成要重新授权
  if (e instanceof PanCliError && e.kind === 'auth')
    setAccount({ state: e.authUrl ? 'pending' : 'out', authUrl: e.authUrl, message: e.message })
  const msg = (e as Error).message || String(e)
  log.warn('baidu-pan', '操作失败', { path: c.req.routePath, error: msg })
  return c.json({ error: msg }, 400)
}

const body = async (c: Context) => (await c.req.json().catch(() => null)) as unknown

/** 链接和提取码合起来认：单独填的提取码优先 */
function shareOf(link: string, pwd?: string) {
  const s = parseShareInput(link)
  if ('error' in s) throw new Error(s.error)
  const own = pwd?.trim() ?? ''
  if (!validPwd(own)) throw new Error(t('提取码是 4 位字母或数字'))
  return { url: s.url, pwd: own || s.pwd }
}

const titleOf = (files: { name: string }[]) =>
  files.length > 1 ? t('{name} 等 {n} 项', { name: files[0]!.name, n: files.length }) : files[0]!.name

export function baiduPanApi() {
  const app = new Hono()
  const act = (p: string, fn: (job: PanJob) => Promise<void>) =>
    app.post(p, async (c) => {
      const job = await findJob(c.req.param('id') ?? '')
      if (!job) return c.json({ error: t('找不到这条下载记录') }, 404)
      try {
        await fn(job)
        return c.json(await overview())
      } catch (e) {
        return fail(c, e)
      }
    })

  app.get(C.pan.path, async (c) => {
    // 小工具列表上的那一句现状：只要面板记着的，不为它连百度查登录
    if (c.req.query('peek')) return c.json(await overview())
    const o = await overview(true)
    // 查登录要连百度，不让页面等：先给出已知的，查完推过去
    if (o.cli.installed && !o.cli.tooOld) void checkAccount().then(kick)
    else if (currentAccount().state === 'checking') setAccount({ state: 'out' })
    return c.json({ ...o, account: currentAccount() })
  })
  app.post(C.panInstall.path, async (c) => {
    void installCli(() => push(false))
      .then(() => checkAccount(true))
      .catch((e: Error) => setAccount({ state: 'error', message: e.message }))
    return c.json(await overview())
  })
  app.post(C.panLogin.path, async (c) => {
    if (!C.panLogin.body.safeParse(await body(c)).success) return c.json({ error: t('先看过安全须知再授权') }, 400)
    try {
      if ((await login()).state === 'in') void kick()
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.panLogout.path, async (c) => {
    try {
      await logout()
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.panRefresh.path, async (c) => {
    if ((await checkAccount(true)).state === 'in') void kick()
    return c.json(await overview())
  })
  app.put(C.panSettings.path, async (c) => {
    const p = C.panSettings.body.safeParse(await body(c))
    if (!p.success) return c.json({ error: t('时间要写成 00:00 这样') }, 400)
    ;(await panState()).settings = p.data
    await savePanState()
    void kick()
    push()
    return c.json(await overview())
  })
  app.post(C.panShare.path, async (c) => {
    const p = C.panShare.body.safeParse(await body(c))
    if (!p.success) return c.json({ error: t('先贴一个百度网盘的分享链接') }, 400)
    try {
      const s = shareOf(p.data.link, p.data.pwd)
      const data = await bdpan([
        'transfer',
        'list',
        s.url,
        ...(s.pwd ? ['-p', s.pwd] : []),
        ...(p.data.dir ? ['--source-dir', p.data.dir] : []),
        '--page',
        String(p.data.page ?? 1),
        '--page-size',
        String(PAGE),
      ])
      return c.json({ items: readFiles(data), hasMore: hasMore(data) })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.panDrive.path, async (c) => {
    const p = C.panDrive.body.safeParse(await body(c))
    if (!p.success) return c.json({ error: t('目录不对') }, 400)
    try {
      const dir = relRemote(p.data.dir ?? '')
      return c.json({ items: readFiles(await bdpan(['ls', ...(dir ? [dir] : [])])), hasMore: false })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post(C.panStart.path, async (c) => {
    const p = C.panStart.body.safeParse(await body(c))
    if (!p.success) return c.json({ error: t('下载参数不对') }, 400)
    const b = p.data
    try {
      const share = b.link ? { ...shareOf(b.link, b.pwd), all: !!b.all } : undefined
      if (share && !share.all && b.files.some((f) => !/^\d+$/.test(f.fsid)))
        throw new Error(t('百度没给这些文件的编号，没法单独选：回到第一层全选再下'))
      if (!share && b.via === 'client') throw new Error(t('已经在你网盘里的文件，直接在百度客户端里下就行'))
      const s = await panState()
      const dir = b.dir?.trim() || defaultDownloadDir()
      if (!path.isAbsolute(dir)) throw new Error(t('保存目录要写完整路径'))
      s.settings.dir = b.dir?.trim() ?? ''
      await addJob({ title: titleOf(b.files), share, files: b.files, via: b.via, when: b.when, dir })
      return c.json(await overview())
    } catch (e) {
      return fail(c, e)
    }
  })
  act(C.panCancel.path, cancelJob)
  act(C.panRetry.path, retryJob)
  act(C.panNow.path, startNow)
  act(C.panReveal.path, async (job) => {
    const file = job.outputs.find((f) => existsSync(f))
    if (!file) throw new Error(t('文件已经不在了：{path}', { path: job.outputs[0] ?? job.dir }))
    await revealItem(file)
  })
  app.delete(C.panRemove.path, async (c) => {
    const job = await findJob(c.req.param('id') ?? '')
    if (job) await removeJob(job)
    return c.json(await overview())
  })
  app.post(C.panClear.path, async (c) => {
    await clearEnded()
    return c.json(await overview())
  })
  return app
}
