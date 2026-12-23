/**
 * 按目录认 P4 工作区、给没有配置文件的工作区建一个（server/vcs/p4-workspace.ts、p4-config-file.ts）。
 * 假 p4 的输出照真的 P4 服务器（2025.1）抄。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { isInside } from '../../shared/doc-root.ts'
import type { P4Run } from '../p4-split.ts'
import { ensureP4Config } from './p4-config-file.ts'
import { p4WorkspaceOf, setValue } from './p4-workspace.ts'

interface Client {
  client: string
  root: string
  host?: string
  alt?: string
  /** 根目录读出来是乱码时，p4 自己知道的真路径 */
  at?: string
}
interface World {
  clients: Client[]
  /** 不带 -c 时 p4 用的工作区；没设就是机器名（多半不存在） */
  current?: string
  /** 连不上：没设 P4PORT */
  offline?: boolean
  /** 来源目录 p4 set 出来的 */
  fromSet?: string
  p4config?: string
}

const HOST = 'LFSH-01'
/** 一台假的 P4 服务器：dir 是目标目录，别的目录当来源 */
const fake = (dir: string, w: World) => {
  const calls: string[][] = []
  const p4 =
    (cwd: string): P4Run =>
    async (args) => {
      calls.push(args)
      const opt = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)
      const cmd = args.find((a) => ['info', 'clients', 'set', 'where'].includes(a))
      const ok = (out: string) => ({ ok: true, out, err: '' })
      if (cmd === 'set')
        return ok(args.at(-1) === 'P4CONFIG' ? `P4CONFIG=${w.p4config ?? 'p4config.txt'}` : (w.fromSet ?? ''))
      if (w.offline && cwd === dir && !opt('-p'))
        return { ok: false, out: '', err: 'Perforce client error:\n\tConnect to server failed; check $P4PORT.' }
      const file = path.join(dir, w.p4config ?? 'p4config.txt')
      const cfg =
        w.p4config !== '' && existsSync(file)
          ? /P4CLIENT=(.+)/.exec(readFileSync(file, 'utf8'))?.[1]?.trim()
          : undefined
      const name = opt('-c') ?? cfg ?? w.current ?? HOST
      const c = w.clients.find((x) => x.client === name)
      // 真的 p4 这时退出码也是 0
      if (cmd === 'where')
        return isInside(dir, c?.at ?? '')
          ? ok(`//depot/... //${name}/... ${dir}`)
          : { ok: true, out: '', err: `Path '${args.at(-1)}' is not under client's root '${c?.root}'.` }
      if (cmd === 'info')
        return ok(
          `... userName me\n... clientName ${c ? name : '*unknown*'}\n${c ? `... clientRoot ${c.root}\n` : ''}... clientHost ${HOST}`,
        )
      return ok(
        w.clients
          .map(
            (x) =>
              `... client ${x.client}\n... Root ${x.root}\n${x.alt ? `... AltRoots0 ${x.alt}\n` : ''}... Host ${x.host ?? ''}`,
          )
          .join('\n\n'),
      )
    }
  return { p4, calls }
}
const DIR = 'G:\\Project\\me_1_1'
const main = { client: 'me_main', root: 'G:\\Project\\me_main', host: HOST }
const own = { client: 'me_1_1', root: 'g:\\project\\me_1_1', host: HOST.toLowerCase() }

test('p4 自己认得出的照用；没有配置、或认成别的工作区时按根目录找，命令带上 -c', async () => {
  const right = fake(DIR, { clients: [main, own], current: 'me_1_1' })
  const a = await p4WorkspaceOf(DIR, right.p4)
  assert.ok(!('error' in a) && a.client === 'me_1_1' && !a.found)
  assert.equal(right.calls.length, 1, '认得出的只多问一次 info')
  await a.run(['opened'])
  assert.deepEqual(right.calls.at(-1), ['-c', 'me_1_1', 'opened'], '中途多出配置文件也不会换工作区')
  // 不是 unicode 的服务器，中文读出来是乱码：根目录管不管这里问 p4 自己；名字是乱码的不能用 -c 传回去
  const cn = { client: '\uFFFD\uFFFD_1', root: 'G:\\\uFFFD\uFFFD\\a', at: 'G:\\项目\\a' }
  const there = fake(cn.at, { clients: [cn], current: cn.client })
  const odd = await p4WorkspaceOf(cn.at, there.p4)
  assert.ok(!('error' in odd) && odd.client === cn.client && !odd.found)
  await odd.run(['opened'])
  assert.deepEqual(there.calls.at(-1), ['opened'])
  const away = await p4WorkspaceOf(DIR, fake(DIR, { clients: [cn, own], current: cn.client }).p4)
  assert.ok(!('error' in away) && away.client === 'me_1_1', '全局 P4CLIENT 指着的中文目录不管这里')

  for (const current of [undefined, 'me_main']) {
    const w = fake(DIR, { clients: [main, own], current })
    const r = await p4WorkspaceOf(DIR, w.p4)
    assert.ok(!('error' in r) && r.client === 'me_1_1' && r.found, `现在的工作区：${current ?? '机器名'}`)
    await r.run(['opened'])
    assert.deepEqual(w.calls.at(-1), ['-c', 'me_1_1', 'opened'])
  }
  // 备用根目录也认；根目录更长的（套在里面的工作区）更准；别的机器上的不用
  const nested = fake(DIR, {
    clients: [
      { client: 'whole', root: 'G:\\Project' },
      { client: 'alt', root: '/x', alt: DIR },
      { client: 'other', root: DIR, host: 'PC2' },
    ],
  })
  const n = await p4WorkspaceOf(DIR, nested.p4)
  assert.ok(!('error' in n) && n.client === 'alt')
  const outer = fake(DIR, {
    clients: [
      { client: 'whole', root: 'G:\\Project' },
      { client: 'other', root: DIR, host: 'PC2' },
    ],
  })
  const o = await p4WorkspaceOf(DIR, outer.p4)
  assert.ok(!('error' in o) && o.client === 'whole')
  assert.equal(o.found?.closer, 'other（PC2）', '有更贴近、但属于别的机器的要说出来')
})

test('连服务器地址都没有时借来源目录的，不带密码；认不出时说清原因，不瞎猜', async () => {
  const set = 'P4PORT=ssl:p4:1666\nP4USER=me\nP4PASSWD=your-password\nP4CLIENT=me_main'
  const w = fake(DIR, { clients: [main, own], offline: true, fromSet: set })
  const r = await p4WorkspaceOf(DIR, w.p4, main.root)
  assert.ok(!('error' in r))
  assert.deepEqual(r.found?.settings, { P4PORT: 'ssl:p4:1666', P4USER: 'me', P4CLIENT: 'me_1_1' })
  await r.run(['opened'])
  assert.deepEqual(w.calls.at(-1), ['-p', 'ssl:p4:1666', '-u', 'me', '-c', 'me_1_1', 'opened'])

  const err = async (world: World) => {
    const x = await p4WorkspaceOf(DIR, fake(DIR, world).p4)
    return 'error' in x ? x.error : ''
  }
  assert.match(await err({ clients: [main, own], offline: true }), /问 P4 失败：.*Connect to server failed/)
  assert.match(await err({ clients: [main] }), /用户 me 名下也没有根目录包含它的工作区/)
  assert.match(await err({ clients: [main], current: 'me_main' }), /用的是工作区「me_main」[\s\S]*不包含这个目录/)
  assert.match(await err({ clients: [{ ...own, host: 'PC2' }] }), /只能在别的机器上用：me_1_1（PC2）/)
  // 同一个根目录，其中一个末尾多写了斜杠，也是分不清
  const dup = { ...own, client: 'dup', root: `${own.root}\\` }
  assert.match(await err({ clients: [own, dup] }), /me_1_1、dup，分不清[\s\S]*问用户用哪个/)
  assert.match(await err({ clients: [{ ...own, client: '\uFFFD_1' }] }), /名字读出来是乱码[\s\S]*在 P4V 里看一下/)
  const twice = await p4WorkspaceOf(DIR, fake(DIR, { clients: [{ ...own, host: 'PC2' }], fromSet: set }).p4, main.root)
  assert.ok('error' in twice && twice.error.split('PC2').length === 2, '借来源的连接又找一遍时不重复列')
  // 老版本的 p4 不认 -q，值后面带来源
  assert.equal(setValue("P4PORT=p4:1666 (config 'G:\\a\\p4config.txt')\nP4USER=me (set)", 'P4USER'), 'me')
})

test('建 p4config.txt：写在目标目录里；已有的不改；建了不起作用就删掉、改说带 -c', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ap-p4cfg-')))
  const dir = path.join(root, 'Game')
  const file = path.join(dir, 'p4config.txt')
  mkdirSync(dir)
  try {
    const at = async (w: Partial<World> = {}, cwd = dir) => {
      const { p4 } = fake(cwd, { clients: [{ client: 'ws', root, host: HOST }], ...w })
      const r = await p4WorkspaceOf(cwd, p4, 'from')
      assert.ok(!('error' in r), 'error' in r ? r.error : '')
      return ensureP4Config(r, cwd, p4(cwd))
    }
    // 目标是工作区里的子目录：只写进目标目录，不影响旁边的目录
    assert.match(await at(), /工作区「ws」，已经建好 .*p4config\.txt（P4CLIENT=ws）/)
    assert.equal(readFileSync(file, 'utf8').trim(), 'P4CLIENT=ws')
    assert.equal(existsSync(path.join(root, 'p4config.txt')), false)
    assert.equal(await at(), '', '建好以后 p4 自己就认得出，不再提')

    // 已有的文件写对了工作区、只缺服务器地址：照它认，说清缺什么；手动跑的办法要带全
    const far = { offline: true, fromSet: 'P4PORT=p4:1666' }
    assert.match(
      await at({ ...far, clients: ['ws', 'dup'].map((client) => ({ client, root })) }),
      /工作区「ws」；.*已经有了，没有改它：没写 P4PORT（应该是 p4:1666）。.*-p p4:1666 -c ws/,
    )
    writeFileSync(file, 'P4CLIENT=gone\n')
    assert.match(await at(), /没有改它：P4CLIENT 写的是 gone（应该是 ws）/)
    assert.equal(readFileSync(file, 'utf8'), 'P4CLIENT=gone\n')
    rmSync(file)

    assert.match(await at({ p4config: '' }), /没有设 P4CONFIG[\s\S]*没建[\s\S]*-c ws/)
    assert.equal(existsSync(file), false)

    // 目录联接：给 p4 的路径换成工作区根目录下的写法，配置文件照样建在目标目录里
    const link = `${root}-link`
    symlinkSync(root, link, 'junction')
    const { p4 } = fake(link, { clients: [{ client: 'ws', root, host: HOST }] })
    const ws = await p4WorkspaceOf(link, p4)
    rmSync(link)
    assert.ok(!('error' in ws))
    assert.equal(ws.dir, root)

    const deaf: P4Run = async (args) =>
      args.includes('info') ? { ok: true, out: '... clientName *unknown*', err: '' } : p4(root)(args)
    assert.match(await ensureP4Config(ws, dir, deaf), /没有按它走，已经删掉[\s\S]*-c ws/)
    assert.equal(existsSync(file), false, '不起作用的不留下')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
