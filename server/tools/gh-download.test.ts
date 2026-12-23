/** GitHub 加速下载登记成后台作业（ADR 0075）：下载源换成本机的假服务，先给一半就停住 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../shared/i18n.ts'
import { resolveSources, toSettingList } from '../../shared/github-sources/registry.ts'
import type { GhDownloadJob } from '../../shared/tools/gh-download.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-gh-download-'))
process.env.AGENT_PANEL_DATA = path.join(root, 'data')
const { ghDownloadApi } = await import('./gh-download.ts')
const { cancelJob, jobLog, listJobs, stopJobsForRestart } = await import('../jobs/registry.ts')
const { getSettings, saveSettings } = await import('../settings.ts')
after(() => rm(root, { recursive: true, force: true }))

test(
  '下载在「后台任务」里看得到、取消真的断开并删掉半截文件；面板要重启时只停下，下过的留着',
  { timeout: 30_000 },
  async () => {
    const body = Buffer.alloc(200_000, 'x')
    let open = 0
    const server = createServer((req, res) => {
      open++
      res.on('close', () => open--)
      const span = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')
      if (span && req.url!.endsWith('/range.zip')) {
        // 和 GitHub 一样按 Range 分片给：每片给一半就停住
        const [from, to] = [Number(span[1]), Number(span[2])]
        res.writeHead(206, {
          'Content-Range': `bytes ${from}-${to}/${body.length}`,
          'Content-Length': to - from + 1,
        })
        if (from === to) return res.end('x')
        return void res.write(body.subarray(from, (from + to) / 2))
      }
      res.writeHead(200, { 'Content-Length': body.length })
      // 探测大小的请求照常回；取内容的先给一半就停住
      if (req.headers.range) return res.end(body)
      res.write(body.subarray(0, body.length / 2))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      // 只留本机这一个来源，不去碰真的 GitHub
      const off = toSettingList(resolveSources([]).map((s) => ({ ...s, enabled: false })))
      const prefix = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      await saveSettings({ ...(await getSettings()), githubSources: [{ id: 'mirror', enabled: true, prefix }, ...off] })
      setLang('zh') // 断言对的是中文原文；存设置时会按设置里的语言再设一次，所以放在后面
      const app = ghDownloadApi()
      const out = path.join(root, 'out')
      const start = async (name: string) => {
        const r = await app.request('/tools/gh-download', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url: `https://github.com/a/b/releases/download/v1/${name}`,
            dir: out,
            source: 'auto',
          }),
        })
        assert.equal(r.status, 200, await r.clone().text())
        const job = listJobs().at(-1)!
        while (!((job.done ?? 0) > 0)) await new Promise((ok) => setTimeout(ok, 20))
        return job
      }
      const pageJob = async (name: string) => {
        const r = (await (await app.request('/tools/gh-download')).json()) as { jobs: GhDownloadJob[] }
        return r.jobs.find((j) => j.name === name)!
      }

      const a = await start('a.zip')
      assert.deepEqual([a.title, a.tool, a.status, a.total], ['下载 a.zip', 'gh-download', 'running', body.length])
      assert.match(jobLog(a.id)!.lines.join('\n'), /下载来源/)
      assert.equal((await pageJob('a.zip')).status, 'running')
      await cancelJob(a.id)
      while (a.status === 'running' || open) await new Promise((ok) => setTimeout(ok, 20))
      assert.equal(a.status, 'canceled')
      assert.equal((await pageJob('a.zip')).status, 'cancelled')
      assert.deepEqual(await readdir(out), [], '取消后不留半截文件')

      const c = await start('range.zip')
      const at = Date.now()
      await cancelJob(c.id)
      while (c.status === 'running') await new Promise((ok) => setTimeout(ok, 20))
      assert.ok(Date.now() - at < 1000, '分片下载也马上停：以前当成断线，隔几秒重试几次才肯停')
      assert.deepEqual(await readdir(out), [])

      const b = await start('b.zip')
      await stopJobsForRestart()
      assert.equal(b.status, 'canceled')
      assert.ok(existsSync(path.join(out, 'b.zip.part')), '重启前停下的，重贴同一个地址能接着下')
    } finally {
      server.closeAllConnections()
      server.close()
    }
  },
)
