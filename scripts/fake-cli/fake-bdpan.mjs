#!/usr/bin/env node
// 测试用的假 bdpan（百度网盘官方命令行）：输出的形状照官方 bdpan-commands.md 写，不联网、不要账号。
// 用 AGENT_PANEL_BDPAN 指到这个文件。状态放 FAKE_BDPAN_DIR（没有就放用户目录 .fake-bdpan）的 state.json：
// - 授权：第一次 login 给网页地址；目录里有 granted 文件（等于用户在网页里点了同意）后再 login 才算登录
// - 分享：1DemoShare（提取码 demo）能用，1GoneShare 失效，1BusyShare 转存时说还有别的任务
// - 按选的 id 转存是异步的，过 FAKE_BDPAN_DELAY 毫秒才在 ls 里看得到；下载按 FAKE_BDPAN_BPS 字节/秒慢慢写
// - 目录里有 truncate 文件时，下一次下载只写一半就说成功（用一次就删）
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const DIR = process.env.FAKE_BDPAN_DIR || path.join(homedir(), '.fake-bdpan')
const DELAY = Number(process.env.FAKE_BDPAN_DELAY ?? 1500)
const BPS = Number(process.env.FAKE_BDPAN_BPS ?? 3_000_000)
const ROOT = '/apps/bdpan'
mkdirSync(DIR, { recursive: true })
const FILE = path.join(DIR, 'state.json')
const state = existsSync(FILE)
  ? JSON.parse(readFileSync(FILE, 'utf8'))
  : { on: false, drive: [{ path: `${ROOT}/我的备份.zip`, size: 6_000_000, dir: false, at: 0 }] }
const save = () => writeFileSync(FILE, JSON.stringify(state))

const argv = process.argv.slice(2)
appendFileSync(path.join(DIR, 'calls.log'), `${JSON.stringify(argv)}\n`)
const valued = ['-p', '-d', '-t', '--fsid', '--source-dir', '--page', '--page-size']
const skip = ['--auth-flow', '--skill-name', '--skill-version']
const opt = {}
const pos = []
for (let i = 0; i < argv.length; i++) {
  if (valued.includes(argv[i])) opt[argv[i]] = argv[++i]
  else if (skip.includes(argv[i])) i++
  else if (argv[i].startsWith('-')) opt[argv[i]] = true
  else pos.push(argv[i])
}

const print = (v) => console.log(JSON.stringify(v))
// 真的命令行出错时退出码可能还是 0，这里照样
const fail = (error) => {
  print({ code: 1, data: null, error })
  process.exit(0)
}
const abs = (p) => (p.startsWith('/') ? p : `${ROOT}/${p}`).replace(/\/+$/, '')

// 分享里的东西：id 用 19 位，和真的一样超过 2^53，丢了末位就对不上
const SHARE = [
  { id: '1000000000000000001', path: '/share/虚幻引擎资料', dir: true, size: 0 },
  { id: '1000000000000000002', path: '/share/虚幻引擎资料/第一章.pdf', size: 4_200_000 },
  { id: '1000000000000000003', path: '/share/虚幻引擎资料/第二章.pdf', size: 5_100_000 },
  { id: '1000000000000000004', path: '/share/虚幻引擎资料/示例工程', dir: true, size: 0 },
  { id: '1000000000000000005', path: '/share/虚幻引擎资料/示例工程/Demo.zip', size: 8_000_000 },
  { id: '1000000000000000006', path: '/share/示例视频.mp4', size: 36_000_000 },
  { id: '1000000000000000007', path: '/share/说明.txt', size: 1_200 },
]
const base = (p) => p.split('/').pop()
const inDir = (list, dir) => list.filter((f) => f.path.slice(0, f.path.lastIndexOf('/')) === dir)

function checkShare() {
  const url = pos.find((p) => p.includes('/s/')) ?? ''
  if (url.includes('1GoneShare')) fail('获取分享信息失败: errno=13004, msg=share expired')
  const pwd = opt['-p'] ?? url.match(/pwd=(\w{4})/)?.[1]
  if (pwd !== 'demo') fail('分享验证失败: errno=13003, msg=need extraction code')
  return url
}

function put(items, dir, at) {
  for (const it of items) {
    const from = it.path.slice(0, it.path.lastIndexOf('/'))
    for (const f of SHARE.filter((x) => x.path === it.path || x.path.startsWith(`${it.path}/`)))
      state.drive.push({ path: `${abs(dir)}${f.path.slice(from.length)}`, size: f.size, dir: !!f.dir, at })
  }
  save()
}

const lsItem = (f, i) => ({
  fs_id: `@${2000000000000000000n + BigInt(i)}@`,
  fsid: String(2000000000000000000n + BigInt(i)),
  path: f.path,
  server_filename: base(f.path),
  size: f.size,
  isdir: f.dir,
  server_mtime: new Date(1_766_000_000_000 - i * 86_400_000).toISOString(),
  return_url: 'https://pan.baidu.com/union/spirit/launch?from=fake',
})
// fs_id 在真的输出里是不带引号的大整数
const printList = (list) => console.log(JSON.stringify(list).replace(/"@(\d+)@"/g, '$1'))
const there = () => state.drive.filter((f) => f.at <= Date.now())

const cmd = pos.shift()
if (cmd === 'version') {
  console.log('bdpan version 3.9.0 (fake)')
} else if (cmd === 'login') {
  if (!state.on && existsSync(path.join(DIR, 'granted'))) {
    state.on = true
    save()
  }
  if (state.on) print({ code: 0, data: { status: 'authenticated', message: '登录成功', examples: [] }, error: '' })
  else if (!opt['--auth-confirmed']) print({ code: 1, data: { status: 'confirmation_required', message: '请先确认' } })
  else
    print({
      code: 1,
      data: {
        status: 'authorization_required',
        auth_url: 'https://openapi.baidu.com/oauth/2.0/authorize?response_type=cli&key=fake-key',
        message: '请打开链接完成授权',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
    })
} else if (cmd === 'logout') {
  state.on = false
  save()
  rmSync(path.join(DIR, 'granted'), { force: true })
  console.log('已注销')
} else if (cmd === 'whoami') {
  const vip = Number(process.env.FAKE_BDPAN_VIP ?? 0)
  print({
    authenticated: state.on,
    has_valid_token: state.on,
    ...(state.on ? { username: '测试用户', vip_type: vip, is_svip: vip === 2, entitlement_status: 'known' } : {}),
  })
} else if (!state.on) {
  print({ code: 1, data: { status: 'confirmation_required', message: '授权已失效' }, error: '' })
} else if (cmd === 'quota') {
  const used = 1_374_389_534_720
  print({ code: 0, data: { total_bytes: 2_199_023_255_552, used_bytes: used, free_bytes: 0 }, error: '' })
} else if (cmd === 'mkdir') {
  print({ code: 0, data: { message: '已创建文件夹' }, error: '' })
} else if (cmd === 'ls') {
  printList(inDir(there(), abs(pos[0] ?? '')).map(lsItem))
} else if (cmd === 'transfer' && pos[0] === 'list') {
  checkShare()
  const list = inDir(SHARE, opt['--source-dir'] ?? '/share')
  print({
    code: 0,
    data: {
      count: list.length,
      has_more: false,
      list: list.map((f) => ({ fs_id: f.id, name: base(f.path), path: f.path, size: f.size, is_dir: !!f.dir })),
    },
    error: '',
  })
} else if (cmd === 'transfer') {
  const url = checkShare()
  if (url.includes('1BusyShare')) fail('转存失败: errno=13071, msg=task running')
  if (pos[0] === 'select') {
    const ids = opt['--fsid'].split(',')
    const items = SHARE.filter((f) => ids.includes(f.id))
    if (items.length !== ids.length) fail(`转存失败: 找不到文件 ${ids}`)
    put(items, opt['-d'], Date.now() + DELAY)
    print({ code: 0, data: { status: 'submitted', task_id: '900000000000000001' }, error: '' })
  } else {
    put(inDir(SHARE, '/share'), opt['-d'], 0)
    const files = inDir(there(), abs(opt['-d']))
    print({
      saved_path: `我的应用数据/bdpan/${opt['-d']}/`,
      count: files.length,
      files: files.map((f, i) => ({ name: base(f.path), path: f.path, fsid: String(i), size: f.size, is_dir: f.dir })),
    })
  }
} else if (cmd === 'download') {
  const from = abs(pos[0])
  const all = there().filter((f) => !f.dir && (f.path === from || f.path.startsWith(`${from}/`)))
  if (!all.length) fail(`下载失败: errno=-9, file not found: ${pos[0]}`)
  const cut = existsSync(path.join(DIR, 'truncate'))
  rmSync(path.join(DIR, 'truncate'), { force: true })
  for (const f of all) {
    const to = pos[1] + f.path.slice(from.length)
    mkdirSync(path.dirname(to), { recursive: true })
    writeFileSync(to, '')
    const size = cut ? Math.floor(f.size / 2) : f.size
    for (let n = 0; n < size;) {
      const chunk = Math.min(size - n, Math.max(1, Math.floor(BPS / 10)))
      appendFileSync(to, Buffer.alloc(chunk, 65))
      n += chunk
      if (n < size) await sleep(100)
    }
  }
  print({ code: 0, data: { message: '下载成功', remote: pos[0], local: pos[1] }, error: '' })
} else {
  fail(`fake bdpan: 不支持的命令 ${cmd}`)
}
