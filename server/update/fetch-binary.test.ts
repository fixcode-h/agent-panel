import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setLang } from '../../shared/i18n.ts'

process.env.AGENT_PANEL_DATA = await mkdtemp(path.join(tmpdir(), 'agent-panel-fetchbin-data-'))
const { fetchBinary, fetchFiles } = await import('./fetch-binary.ts')
setLang('zh')

/** 做一个 tgz（里面 aliyun、helper 两个文件），起本机服务给它，/broken 给一样大小的别的内容，/slow 先给一半、放行后再给完 */
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-panel-fetchbin-'))
  await mkdir(path.join(dir, 'src'))
  await writeFile(path.join(dir, 'src', 'aliyun'), 'fake aliyun binary')
  await writeFile(path.join(dir, 'src', 'helper'), 'fake helper binary')
  execFileSync('tar', ['-czf', path.join(dir, 'pkg.tgz'), '-C', path.join(dir, 'src'), 'aliyun', 'helper'])
  const pkg = await readFile(path.join(dir, 'pkg.tgz'))
  /** 真正取内容的请求（探测大小的那次不算）、下到一半被对方断开的次数、等着放行的 */
  const slow = { hits: 0, dropped: 0, go: [] as (() => void)[] }
  const server = createServer((req, res) => {
    if (req.url === '/slow.tgz' && !req.headers.range) {
      slow.hits++
      res.writeHead(200, { 'Content-Length': pkg.length })
      res.write(pkg.subarray(0, pkg.length / 2))
      res.on('close', () => !res.writableEnded && slow.dropped++)
      slow.go.push(() => res.end(pkg.subarray(pkg.length / 2)))
      return
    }
    const body = req.url === '/broken.tgz' ? Buffer.alloc(pkg.length, 1) : pkg
    res.writeHead(200, { 'Content-Length': body.length })
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { dir, base, slow, sha256: createHash('sha256').update(pkg).digest('hex'), close: () => server.close() }
}

const until = async (ok: () => boolean) => {
  while (!ok()) await new Promise((r) => setTimeout(r, 10))
}

test('fetchBinary：下载、核对 SHA256、解出可执行文件，进度报到 100', async () => {
  const f = await fixture()
  try {
    const dest = path.join(f.dir, 'bin', 'aliyun')
    const percents: number[] = []
    const sources: string[] = []
    await fetchBinary({ urls: [`${f.base}/pkg.tgz`], sha256: f.sha256, entry: 'aliyun' }, dest, {
      onPercent: (n) => percents.push(n),
      onSource: (s) => sources.push(s),
    })
    assert.equal(await readFile(dest, 'utf8'), 'fake aliyun binary')
    assert.equal(percents.at(-1), 100)
    assert.deepEqual(sources, [new URL(f.base).host])
    // 包和解压目录都清掉，只留可执行文件
    assert.equal(existsSync(path.join(f.dir, 'bin', '.pkg.tgz')), false)
  } finally {
    f.close()
  }
})

test('fetchBinary：校验不对就删掉下载的包并报错，不留下可执行文件', async () => {
  const f = await fixture()
  try {
    const dest = path.join(f.dir, 'bin2', 'aliyun')
    await assert.rejects(
      fetchBinary({ urls: [`${f.base}/broken.tgz`], sha256: f.sha256, entry: 'aliyun' }, dest, {
        onPercent: () => {},
        onSource: () => {},
      }),
      /校验不通过/,
    )
    assert.equal(existsSync(dest), false)
    assert.equal(existsSync(path.join(f.dir, 'bin2', '.broken.tgz')), false)
  } finally {
    f.close()
  }
})

test('fetchFiles：一个包里要几个文件，只下一次全放好；包里没有的告诉调用方', async () => {
  const f = await fixture()
  try {
    const at = (n: string) => path.join(f.dir, 'bin3', n)
    const files = ['aliyun', 'helper', 'gone'].map((n) => ({ entry: n, dest: at(`${n}-1.0`) }))
    const h = { onPercent: () => {}, onSource: () => {} }
    assert.deepEqual(await fetchFiles({ urls: [`${f.base}/pkg.tgz`], sha256: f.sha256 }, files, h), ['gone'])
    assert.equal(await readFile(at('aliyun-1.0'), 'utf8'), 'fake aliyun binary')
    assert.equal(await readFile(at('helper-1.0'), 'utf8'), 'fake helper binary')
  } finally {
    f.close()
  }
})

test(
  '几处同时要同一个包：只下一次，进度都收得到；一处取消不影响别处，都取消才真的停，之后能重新下',
  {
    timeout: 20_000,
  },
  async () => {
    const f = await fixture()
    try {
      const dest = path.join(f.dir, 'bin4', 'aliyun')
      const want = () => {
        const stop = new AbortController()
        const it = { percent: -1, stop }
        const done = fetchBinary({ urls: [`${f.base}/slow.tgz`], sha256: f.sha256, entry: 'aliyun' }, dest, {
          signal: stop.signal,
          onPercent: (n) => (it.percent = n),
          onSource: () => {},
        })
        done.catch(() => {})
        return Object.assign(it, { done })
      }
      const a = want()
      await until(() => a.percent > 0)
      // 后来的马上知道下到哪了
      const b = want()
      await until(() => b.percent > 0)
      a.stop.abort()
      await assert.rejects(a.done, /已取消/)
      f.slow.go[0]()
      await b.done
      assert.equal(await readFile(dest, 'utf8'), 'fake aliyun binary')
      assert.deepEqual([f.slow.hits, f.slow.dropped], [1, 0])

      const [c, d] = [want(), want()]
      await until(() => c.percent > 0 && d.percent > 0)
      c.stop.abort()
      d.stop.abort()
      await assert.rejects(d.done, /已取消/)
      const again = want()
      await until(() => f.slow.dropped === 1 && again.percent > 0)
      f.slow.go[2]()
      await again.done
      assert.equal(f.slow.hits, 3)
    } finally {
      f.close()
    }
  },
)
