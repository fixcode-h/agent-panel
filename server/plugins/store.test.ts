import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../shared/i18n.ts'
import { parseRepo } from './github.ts'
import { packageRoot, parseManifest } from './store.ts'
import { makeZip } from './zip-test-kit.ts'
import { readZip, safeRel } from './zip.ts'

setLang('zh')
const manifest = (extra: Record<string, unknown> = {}) => ({ id: 'demo', name: 'Demo', version: '1.0.0', ...extra })

test('插件包 zip：deflate 解得开，GitHub 源码包外面那层「仓库名-ref/」能剥掉，子目录能指定', () => {
  const files = readZip(
    makeZip({
      'agent-plugins-main/README.md': '# x',
      'agent-plugins-main/demo/plugin.json': JSON.stringify(manifest()),
      'agent-plugins-main/demo/web/index.js': 'export default () => ({})',
    }),
  )
  assert.equal(files.find((f) => f.name.endsWith('index.js'))?.data.toString(), 'export default () => ({})')
  assert.equal(packageRoot(files, 'demo'), 'agent-plugins-main/demo/')
  assert.throws(() => packageRoot(files), /包里没有 plugin\.json/)
  // Release 附件：包根就是 zip 根
  assert.equal(packageRoot(readZip(makeZip({ 'plugin.json': '{}' }))), '')
  assert.throws(() => readZip(Buffer.from('not a zip')), /不是 zip 文件/)
})

test('包里的路径不许跳出包目录', () => {
  assert.ok(safeRel('web/index.js'))
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\..\\x']) assert.ok(!safeRel(bad), bad)
})

test('清单：保留的 id、接口版本、和内置模板撞 key 的、入口跳出包目录的都拒绝', () => {
  assert.equal(parseManifest(manifest()).id, 'demo')
  assert.throws(() => parseManifest(manifest({ id: 'market' })), /market/)
  assert.throws(() => parseManifest(manifest({ id: 'Bad Id' })), /plugin\.json 格式不对/)
  assert.throws(() => parseManifest(manifest({ api: 99 })), /插件接口 99.*先升级面板/)
  // 更新的插件清单里有这个面板不认识的写法时，要说升级面板，不能说「格式不对」
  assert.throws(() => parseManifest(manifest({ api: 99, taskModes: 'x' })), /先升级面板/)
  assert.throws(
    () =>
      parseManifest(
        manifest({ agents: [{ key: 'developer', category: '开发', agent: { name: 'x', instructions: 'x' } }] }),
      ),
    /developer/,
  )
  assert.throws(() => parseManifest(manifest({ server: '../evil.js' })), /evil/)
})

test('GitHub 地址：owner/repo、完整链接、带分支和子目录的链接都认', () => {
  assert.deepEqual(parseRepo('fixcode-h/agent-plugins'), { repo: 'fixcode-h/agent-plugins' })
  assert.deepEqual(parseRepo('https://github.com/fixcode-h/agent-plugins.git'), { repo: 'fixcode-h/agent-plugins' })
  assert.deepEqual(parseRepo('https://github.com/a/b/tree/dev/plugins/x'), {
    repo: 'a/b',
    ref: 'dev',
    path: 'plugins/x',
  })
  assert.throws(() => parseRepo('not a repo'), /owner\/repo/)
})

test('清单：接口 11 的字段要写 api 11，路径不许跳出包，页面指的托管进程要存在', () => {
  assert.throws(() => parseManifest(manifest({ api: 10, env: { FOO: '1' } })), /"api": 11/)
  assert.equal(parseManifest(manifest({ api: 11, env: { PATH: { prepend: ['bin'] } } })).api, 11)
  assert.throws(() => parseManifest(manifest({ api: 11, env: { PATH: { prepend: ['../bin'] } } })), /PATH/)
  assert.throws(
    () => parseManifest(manifest({ api: 11, webPages: [{ id: 'app', label: 'App', url: 'service:app/' }] })),
    /托管进程 app/,
  )
  assert.throws(
    () => parseManifest(manifest({ api: 11, services: [{ id: 'app', command: 'node', cwd: '../x' }] })),
    /工作目录/,
  )
})
