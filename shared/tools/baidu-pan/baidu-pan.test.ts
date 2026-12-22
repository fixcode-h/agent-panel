import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../i18n.ts'
import { bdpanInstaller, parseBdpanVersion, versionBelow } from './cli.ts'
import { parseShareInput } from './link.ts'
import { inNight, untilNight } from './night.ts'
import {
  PanCliError,
  findJson,
  isSubmitted,
  openUrlOf,
  readFiles,
  readLogin,
  readOutput,
  readQuota,
  readWhoami,
  relRemote,
} from './output.ts'
import type { PanFile, PanJob } from './schema.ts'
import { isPicked, pickedSize, togglePick } from './select.ts'
import { arrange, nextSort, recentShares } from './view.ts'

setLang('zh') // 断言对的是中文原文

const kindOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e as PanCliError
  }
  throw new Error('应该报错')
}

test('分享链接：整段文字、带 pwd 的地址、旧式 init 地址都认得', () => {
  assert.deepEqual(parseShareInput('https://pan.baidu.com/s/1AbC_d-9?pwd=x7k2'), {
    url: 'https://pan.baidu.com/s/1AbC_d-9',
    pwd: 'x7k2',
  })
  assert.deepEqual(
    parseShareInput(
      '通过网盘分享的文件：资料.zip\n链接: https://pan.baidu.com/s/1AbCdEf 提取码: 9q8w \n--来自百度网盘',
    ),
    { url: 'https://pan.baidu.com/s/1AbCdEf', pwd: '9q8w' },
  )
  assert.deepEqual(parseShareInput('https://pan.baidu.com/share/init?surl=AbCdEf&pwd=1234'), {
    url: 'https://pan.baidu.com/s/1AbCdEf',
    pwd: '1234',
  })
  assert.deepEqual(parseShareInput('pan.baidu.com/s/1AbCdEf'), { url: 'https://pan.baidu.com/s/1AbCdEf', pwd: '' })
  assert.ok('error' in parseShareInput('https://example.com/s/1AbCdEf'))
  assert.ok('error' in parseShareInput('  '))
})

test('夜里下：跨零点和不跨零点的时段，离开始还有多久', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m)
  const day = { from: '00:00', to: '08:00' }
  assert.equal(inNight(at(3), day), true)
  assert.equal(inNight(at(8), day), false)
  assert.equal(untilNight(at(23), day), 3600_000)
  const cross = { from: '23:00', to: '07:00' }
  assert.equal(inNight(at(23, 30), cross), true)
  assert.equal(inNight(at(6, 59), cross), true)
  assert.equal(inNight(at(12), cross), false)
  assert.equal(untilNight(at(12), cross), 11 * 3600_000)
  assert.equal(inNight(at(12), { from: '05:00', to: '05:00' }), true)
})

test('安装器：按系统挑，没有的系统返回 null；版本比较按数字', () => {
  assert.match(bdpanInstaller('win32', 'x64')!.url, /3\.8\.4\/bdpan-installer-windows-amd64\.exe$/)
  assert.equal(bdpanInstaller('win32', 'arm64')!.name, 'bdpan-installer-windows-amd64.exe')
  assert.equal(bdpanInstaller('darwin', 'arm64')!.sha256.length, 64)
  assert.equal(bdpanInstaller('freebsd', 'x64'), null)
  assert.equal(parseBdpanVersion('bdpan version v3.9.0 (abc)'), '3.9.0')
  assert.equal(parseBdpanVersion('dev'), '')
  assert.equal(versionBelow('3.8.14', '3.9.0'), true)
  assert.equal(versionBelow('3.10.0', '3.9.0'), false)
  assert.equal(versionBelow('3.9.0', '3.9.0'), false)
})

test('命令行输出：前面夹提示行也能读，大整数 id 不丢末位', () => {
  const v = readFiles(
    readOutput(`有新版本可用
[{"fs_id": 1234567890123456789, "path": "/apps/bdpan/a.zip", "server_filename": "a.zip", "size": 12, "isdir": false}]`),
  )
  assert.deepEqual(v, [
    { fsid: '1234567890123456789', name: 'a.zip', path: '/apps/bdpan/a.zip', size: 12, isDir: false },
  ])
  assert.equal(findJson('不是 JSON'), undefined)
})

test('命令行输出：退出码 0 但 code 非 0 也算失败，错误码换成中文，报错里不带网址', () => {
  const pwd = kindOf(() => readOutput('{"code":1,"data":null,"error":"转存失败: errno=13003, msg=x"}'))
  assert.match(pwd.message, /提取码/)
  assert.equal(kindOf(() => readOutput('{"code":1,"error":"errno=13071"}')).kind, 'busy')
  assert.equal(kindOf(() => readOutput('{"code":1,"error":"errno=13072"}')).kind, 'limit')
  const raw = kindOf(() => readOutput('{"code":1,"error":"boom https://openapi.baidu.com/x?key=SECRET"}'))
  assert.ok(!raw.message.includes('SECRET'))
  assert.match(kindOf(() => readOutput('', 'context deadline exceeded')).message, /超时/)
})

test('命令行输出：要授权时带上授权地址，只认百度的域名', () => {
  const out = (status: string, url = '') => JSON.stringify({ code: 1, data: { status, auth_url: url, message: 'm' } })
  const e = kindOf(() => readOutput(out('authorization_required', 'https://openapi.baidu.com/oauth?key=1')))
  assert.equal(e.kind, 'auth')
  assert.equal(readLogin(out('authorization_required', 'https://openapi.baidu.com/oauth?key=1')).state, 'pending')
  assert.equal(readLogin(out('authorization_required', 'https://evil.example/baidu.com/')).state, 'out')
  assert.equal(readLogin(out('confirmation_required')).state, 'out')
  assert.equal(readLogin('{"code":0,"data":{"status":"authenticated"}}').state, 'in')
  assert.equal(kindOf(() => readLogin(out('upgrade_required'))).kind, 'upgrade')
})

test('账号：两个字段都是 true 才算登录，会员类型和容量', () => {
  assert.deepEqual(readWhoami({ authenticated: true, has_valid_token: true, vip_type: 0, username: 'u' }), {
    state: 'in',
    name: 'u',
    vip: 'normal',
  })
  assert.equal(readWhoami({ authenticated: true, has_valid_token: false }).state, 'out')
  assert.equal(readWhoami({ authenticated: true, has_valid_token: true, vip_type: 2 }).vip, 'svip')
  assert.equal(readWhoami({ authenticated: true, has_valid_token: true, vip_type: null }).vip, 'unknown')
  assert.deepEqual(readQuota({ total_bytes: 100, used_bytes: 30 }), { total: 100, used: 30 })
  assert.equal(readQuota({ total_bytes: 0 }), null)
})

test('转存结果：异步任务不算完成；打开地址只认 pan.baidu.com', () => {
  assert.equal(isSubmitted({ status: 'submitted', task_id: '1' }), true)
  const done = {
    count: 1,
    files: [
      {
        name: 'a',
        path: '/apps/bdpan/panel/x/a',
        fsid: '9',
        size: 5,
        is_dir: true,
        return_url: 'https://pan.baidu.com/u',
      },
    ],
  }
  assert.equal(isSubmitted(done), false)
  assert.equal(readFiles(done)[0]!.isDir, true)
  assert.equal(readFiles(done)[0]!.mtime, undefined)
  const times = ['2026-02-25T15:20:00+08:00', 1772004000, '1772004000000', '不是时间'].map(
    (v) => readFiles([{ name: 'a', server_mtime: v }])[0]!.mtime,
  )
  assert.deepEqual(times, [1772004000000, 1772004000000, 1772004000000, undefined])
  assert.equal(openUrlOf(done), 'https://pan.baidu.com/u')
  assert.equal(openUrlOf([{ return_url: 'javascript:alert(1)' }]), '')
  assert.equal(relRemote('/apps/bdpan/panel/x/a'), 'panel/x/a')
  assert.equal(relRemote('/apps/bdpan/-v.zip'), './-v.zip')
})

test('勾选：勾文件夹等于勾里面全部，不会和里面的文件重复提交', () => {
  const f = (path: string, isDir = false, size = 0): PanFile => ({
    fsid: path,
    name: path.split('/').pop()!,
    path,
    size,
    isDir,
  })
  const dir = f('/s/d', true)
  const inner = f('/s/d/a.txt', false, 10)
  const other = f('/s/d2.txt', false, 5)
  let sel = togglePick([], inner, true)
  sel = togglePick(sel, other, true)
  assert.deepEqual(pickedSize(sel), { size: 15, partial: false })
  sel = togglePick(sel, dir, true)
  assert.deepEqual(
    sel.map((s) => s.path),
    ['/s/d2.txt', '/s/d'],
  )
  assert.equal(isPicked(sel, inner), true)
  assert.equal(togglePick(sel, inner, true).length, 2)
  assert.equal(pickedSize(sel).partial, true)
  assert.equal(isPicked(togglePick(sel, dir, false), inner), false)
  // 没给编号时按路径认，不会勾一个等于全勾
  const bare = (path: string) => ({ ...f(path), fsid: '' })
  assert.equal(isPicked([bare('/s/a')], bare('/s/b')), false)
})

test('文件列表：文件夹在前、名字里的数字按大小排、点表头换方向、按名字筛；最近的分享去重', () => {
  const f = (name: string, size = 0, mtime?: number, isDir = false): PanFile => ({
    fsid: name,
    name,
    path: `/s/${name}`,
    size,
    isDir,
    mtime,
  })
  const items = [f('第10章.pdf', 5, 3), f('第2章.pdf', 9, 1), f('资料', 0, 2, true), f('B.TXT', 9)]
  const names = (q: string, key: 'name' | 'size' | 'mtime', desc: boolean) =>
    arrange(items, q, { key, desc }).map((x) => x.name)
  assert.equal(names('', 'name', true)[0], '资料')
  assert.deepEqual(names('章', 'name', false), ['第2章.pdf', '第10章.pdf'])
  assert.equal(names('', 'size', true).at(-1), '第10章.pdf')
  assert.deepEqual(names('', 'mtime', true).slice(0, 3), ['资料', '第10章.pdf', '第2章.pdf'])
  assert.deepEqual(names('b.txt', 'name', false), ['B.TXT'])
  assert.deepEqual(nextSort({ key: 'name', desc: false }, 'name'), { key: 'name', desc: true })
  assert.deepEqual(nextSort({ key: 'name', desc: true }, 'size'), { key: 'size', desc: true })
  const job = (url: string, title: string, createdAt: number) =>
    ({ title, createdAt, files: [f(title)], ...(url ? { share: { url, pwd: 'demo', all: false } } : {}) }) as PanJob
  assert.deepEqual(
    recentShares([job('u1', '旧', 1), job('u2', '二', 2), job('u1', '新', 3), job('', '自己的', 4)]).map(
      (r) => r.title,
    ),
    ['新', '二'],
  )
})
