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
const { fetchBinary } = await import('./fetch-binary.ts')
setLang('zh')

/** 做一个 tgz（里面一个 aliyun 文件），起本机服务给它，/broken 给一样大小的别的内容 */
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-panel-fetchbin-'))
  await mkdir(path.join(dir, 'src'))
  await writeFile(path.join(dir, 'src', 'aliyun'), 'fake aliyun binary')
  execFileSync('tar', ['-czf', path.join(dir, 'pkg.tgz'), '-C', path.join(dir, 'src'), 'aliyun'])
  const pkg = await readFile(path.join(dir, 'pkg.tgz'))
  const server = createServer((req, res) => {
    const body = req.url === '/broken.tgz' ? Buffer.alloc(pkg.length, 1) : pkg
    res.writeHead(200, { 'Content-Length': body.length })
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { dir, base, sha256: createHash('sha256').update(pkg).digest('hex'), close: () => server.close() }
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
