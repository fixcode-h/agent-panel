import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Task } from '../shared/schema.ts'
import type { P4Run } from './p4-split.ts'

// 数据目录换成临时的：目标分支没检出时面板在数据目录里开工作目录（有冲突时留给用户），不能碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-pick-data-'))
const { cherryPickGit, cherryPickP4 } = await import('./cherry-pick.ts')

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
const commit = (cwd: string, file: string, text: string, msg: string) => {
  writeFileSync(path.join(cwd, file), text)
  sh(cwd, 'add', '-A')
  sh(cwd, 'commit', '-q', '-m', msg)
  return sh(cwd, 'rev-parse', 'HEAD')
}
/** 这个对话改过哪些文件：按改文件的工具调用记 */
const taskOf = (files: string[], createdAt = new Date(Date.now() - 3600_000).toISOString()) =>
  ({
    createdAt,
    changes: [],
    messages: [{ role: 'agent', tools: files.map((f) => ({ kind: 'edit', label: f })) }],
  }) as unknown as Task

/** 假 p4 记下打开了哪些文件，fstat 按记的回：面板打开后会 fstat 核对真的打开在新 changelist 里。edit 和真的一样去掉只读 */
const p4Opens = () => {
  const open = new Map<string, string>()
  return (args: string[]) => {
    const [cmd] = args.filter((x) => x !== '-ztag')
    if (['edit', 'add', 'delete'].includes(cmd)) {
      open.set(args.at(-1)!, `... action ${cmd}\n... change ${args[args.indexOf('-c') + 1]}`)
      if (cmd === 'edit' && existsSync(args.at(-1)!)) chmodSync(args.at(-1)!, 0o644)
      return { ok: true, out: '', err: '' }
    }
    if (cmd === 'fstat') return { ok: true, out: open.get(args.at(-1)!) ?? '', err: '' }
    return undefined
  }
}

test('cherry-pick（Git）：只收这个对话自己的提交，混了别的文件、合并提交的整次拒绝，目标分支原有内容不动', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-pick-test-'))
  try {
    sh(dir, 'init', '-q', '-b', 'main')
    // 面板执行 cherry-pick 时用的是仓库自己的提交身份：CI 机器上没有全局配置，这里给仓库设上
    sh(dir, 'config', 'user.name', 't')
    sh(dir, 'config', 'user.email', 't@t')
    commit(dir, 'a.txt', 'a\n', 'base')
    sh(dir, 'branch', 'release')
    // 目标分支上本来就有、当前分支没有的内容：搬完要原样留着
    sh(dir, 'checkout', '-q', 'release')
    commit(dir, 'only-release.txt', 'r\n', 'release only')
    sh(dir, 'checkout', '-q', 'main')
    // 当前分支上别人的提交（不是这个对话改的文件）
    const foreign = commit(dir, 'other.txt', 'x\n', 'someone else')
    const mine = commit(dir, 'a.txt', 'a\nmine\n', 'my fix')
    const task = taskOf(['a.txt'])

    const mixed = await cherryPickGit(dir, 'release', task, [foreign, mine])
    assert.equal(mixed.ok, false)
    assert.match(mixed.info, /other\.txt[\s\S]*不是只含这次修改的提交/)
    assert.equal(sh(dir, 'log', '--format=%s', '-1', 'release'), 'release only', '有一个不合格整次都不做')

    const ok = await cherryPickGit(dir, 'release', task, [mine])
    assert.equal(ok.ok, true, ok.info)
    assert.equal(sh(dir, 'show', 'release:a.txt'), 'a\nmine')
    assert.equal(sh(dir, 'show', 'release:only-release.txt'), 'r', '目标分支原有的内容不动')
    assert.throws(() => sh(dir, 'show', 'release:other.txt'), '别人的提交没被带过去')
    assert.equal(sh(dir, 'branch', '--show-current'), 'main', '不动当前目录')

    // 对话开始前的提交不算这个对话的
    const old = await cherryPickGit(dir, 'release', taskOf(['a.txt'], new Date(Date.now() + 3600_000).toISOString()), [
      mine,
    ])
    assert.match(old.info, /在这个对话开始之前就提交了/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：pending 的改动三方合并进目标（不要求是这个对话改的），在目标建对应的 pending，不 submit', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    // 这次改完的样子：第五行改成 FIVE（have 版本见下面的 print）
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\n')
    // 打开了但没改的文件：和 have 一样，跳过
    writeFileSync(path.join(root, 'src/b.lua'), 'one\ntwo\nthree\n')
    writeFileSync(path.join(target, 'src/b.lua'), 'x\n')
    // 目标分支本来就和这里不同的行（第一行）：不是这次的修改，要原样留着
    writeFileSync(path.join(target, 'src/a.lua'), 'ONE\ntwo\nthree\nfour\nfive\n')
    const calls: string[][] = []
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args, stdin) => {
        calls.push([cwd === target ? 'dst' : 'src', ...args, ...(stdin ? [stdin] : [])])
        const opened = opens(args)
        if (opened) return opened
        const [cmd] = args.filter((x) => x !== '-ztag')
        if (cmd === 'opened')
          return {
            ok: true,
            out: [
              '... depotFile //d/src/a.lua',
              '... action edit',
              '',
              '... depotFile //d/src/b.lua',
              '... action edit',
            ].join('\n'),
            err: '',
          }
        if (cmd === 'where') {
          const f = args.at(-1)!.replace('//d/', '')
          return { ok: true, out: `... path ${path.join(root, f)}`, err: '' }
        }
        if (cmd === 'print') {
          // have 版本：打开前的内容
          writeFileSync(
            args[args.indexOf('-o') + 1],
            args.at(-1)!.includes('a.lua') ? 'one\ntwo\nthree\nfour\nfive\n' : 'one\ntwo\nthree\n',
          )
          return { ok: true, out: '', err: '' }
        }
        if (cmd === 'describe') return { ok: true, out: '... desc 修复跑测图标', err: '' }
        if (cmd === 'change') return { ok: true, out: 'Change 42 created.', err: '' }
        return { ok: true, out: '', err: '' }
      }
    // 不要求是这个对话改的（P4 只守「不 submit」）：对话里一个文件都没改过也照样搬
    const ok = await cherryPickP4(root, target, taskOf([]), '7', p4)
    assert.equal(ok.ok, true, ok.info)
    assert.equal(
      readFileSync(path.join(target, 'src/a.lua'), 'utf8'),
      'ONE\ntwo\nthree\nfour\nFIVE\n',
      '只改这次改的行，目标原有的差异保留',
    )
    assert.equal(readFileSync(path.join(target, 'src/b.lua'), 'utf8'), 'x\n', '打开了没改的文件不搬')
    assert.match(ok.info, /changelist 42[\s\S]*没有 submit/)
    const made = calls.find((c) => c[0] === 'dst' && c[1] === 'change')
    assert.match(made?.at(-1) ?? '', /修复跑测图标（cherry-pick 自 7）/, '对应的 pending 沿用来源的描述')
    assert.ok(!calls.some((c) => c.includes('submit')), '不 submit')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：已经 submit 的 changelist 按「提交前一版 → 提交的版本」三方合并进目标，新增删除照搬，不 submit', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    // 提交之后本地又改过：搬的必须是提交的那一版，不是本地现在的
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\nlocal later\n')
    writeFileSync(path.join(target, 'src/a.lua'), 'ONE\ntwo\nthree\nfour\nfive\n')
    writeFileSync(path.join(target, 'src/old.lua'), 'old\n')
    // 目标里有个文件叫 sub，这次要在 sub/ 下新增：写不进去
    writeFileSync(path.join(target, 'src/sub'), '')
    // 目标里没打开的文件是只读的，p4 print 取出来的也是：合并和写进目标都不能把只读带过去（普通用户才拦得住写入，root 不拦）
    chmodSync(path.join(target, 'src/a.lua'), 0o444)
    // 每个 depot 文件各个版本的内容：a.lua #3 是提交前，#4 是这次提交的；new.lua #1 是这次新增的
    const revs: Record<string, string> = {
      '//d/src/a.lua#3': 'one\ntwo\nthree\nfour\nfive\n',
      '//d/src/a.lua#4': 'one\ntwo\nthree\nfour\nFIVE\n',
      '//d/src/new.lua#1': 'new\n',
      '//d/src/sub/x.lua#1': 'x\n',
    }
    const calls: string[][] = []
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args, stdin) => {
        calls.push([cwd === target ? 'dst' : 'src', ...args, ...(stdin ? [stdin] : [])])
        const opened = opens(args)
        if (opened) return opened
        const [cmd] = args.filter((x) => x !== '-ztag')
        if (cmd === 'describe')
          return {
            ok: true,
            out: [
              '... change 9',
              // 真实输出里多行描述带空行：不能因此把 status / depotFile 分到另一条记录
              '... desc 修复跑测图标',
              'https://example.com/issue/1',
              '',
              '... status submitted',
              '... depotFile0 //d/src/a.lua',
              '... action0 edit',
              '... rev0 4',
              '... depotFile1 //d/src/new.lua',
              '... action1 add',
              '... rev1 1',
              '... depotFile2 //d/src/old.lua',
              '... action2 delete',
              '... rev2 2',
              '... depotFile3 //d/src/sub/x.lua',
              '... action3 add',
              '... rev3 1',
            ].join('\n'),
            err: '',
          }
        if (cmd === 'opened') return { ok: true, out: '', err: '' }
        if (cmd === 'where') {
          const f = args.at(-1)!.replace('//d/', '')
          return { ok: true, out: `... path ${path.join(root, f)}`, err: '' }
        }
        if (cmd === 'print') {
          const spec = args.at(-1)!
          if (!(spec in revs)) return { ok: false, out: '', err: `${spec} - no such file(s).` }
          writeFileSync(args[args.indexOf('-o') + 1], revs[spec], { mode: 0o444 })
          return { ok: true, out: '', err: '' }
        }
        if (cmd === 'change') return { ok: true, out: 'Change 43 created.', err: '' }
        return { ok: true, out: '', err: '' }
      }
    const ok = await cherryPickP4(root, target, taskOf(['src/a.lua']), '9', p4)
    assert.equal(ok.ok, true, ok.info)
    assert.ok(!calls.some((c) => c[1] === 'opened'), '已提交的不按打开的文件找')
    assert.equal(
      readFileSync(path.join(target, 'src/a.lua'), 'utf8'),
      'ONE\ntwo\nthree\nfour\nFIVE\n',
      '只带提交里改的那一行，目标原有差异保留，本地提交后又改的不带',
    )
    assert.equal(readFileSync(path.join(target, 'src/new.lua'), 'utf8'), 'new\n', '新增的按提交的版本放过去')
    for (const f of ['src/a.lua', 'src/new.lua'])
      assert.ok(statSync(path.join(target, f)).mode & 0o200, `${f} 打开着，搬完还能接着改`)
    assert.ok(
      calls.some((c) => c[0] === 'dst' && c[1] === 'delete'),
      '删除的在目标里也删',
    )
    assert.match(ok.info, /已提交的 changelist 9[\s\S]*changelist 43[\s\S]*没有 submit/)
    assert.match(
      ok.info,
      /搬好 3 个文件[\s\S]*有 1 个没搬成：\n- src\/sub\/x\.lua：写不进去（.+）/,
      '一个写不进，别的照样说清楚',
    )
    const made = calls.find((c) => c[0] === 'dst' && c[1] === 'change')
    assert.match(made?.at(-1) ?? '', /修复跑测图标（cherry-pick 自 9）/)
    assert.ok(!calls.some((c) => c.includes('submit')), '不 submit')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：别的 stream 上用户自己提交的 changelist，按 stream 换算路径搬过去', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    // 目标也是同一个项目目录（另一个工作区里的 Game）：相对路径一样
    mkdirSync(path.join(target, 'Src'), { recursive: true })
    writeFileSync(path.join(target, 'Src/a.lua'), 'ONE\ntwo\nthree\nfour\nfive\n')
    writeFileSync(path.join(target, 'Src/gone.lua'), 'gone\n')
    // 子流上的提交：当前工作区在父流 //depot/Dev，映射里没有 //depot/1.0_official_dev 的文件
    const revs: Record<string, string> = {
      '//depot/1.0_official_dev/Game/Src/a.lua#6': 'one\ntwo\nthree\nfour\nfive\n',
      '//depot/1.0_official_dev/Game/Src/a.lua#7': 'one\ntwo\nthree\nfour\nFIVE\n',
    }
    const calls: string[][] = []
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args, stdin) => {
        calls.push([cwd === target ? 'dst' : 'src', ...args, ...(stdin ? [stdin] : [])])
        const opened = opens(args)
        if (opened) return opened
        const [cmd] = args.filter((x) => x !== '-ztag')
        if (cmd === 'describe')
          return {
            ok: true,
            out: [
              '... change 1259263',
              '... status submitted',
              '... desc 修复 hong_main',
              '... depotFile0 //depot/1.0_official_dev/Game/Src/a.lua',
              '... action0 integrate',
              '... rev0 7',
              '... depotFile1 //depot/1.0_official_dev/Game/Src/gone.lua',
              '... action1 delete',
              '... rev1 3',
            ].join('\n'),
            err: '',
          }
        if (cmd === 'client') return { ok: true, out: '... Client hong_main\n... Stream //depot/Dev', err: '' }
        if (cmd === 'where') {
          // 项目目录映射到父流里的 Game 子目录；子流的文件不在这个工作区的映射里
          if (args.at(-1)!.endsWith('...'))
            return { ok: true, out: `... depotFile //depot/Dev/Game/...\n... path ${root}/...`, err: '' }
          return { ok: false, out: '', err: 'file(s) not in client view.' }
        }
        if (cmd === 'print') {
          const spec = args.at(-1)!
          if (!(spec in revs)) return { ok: false, out: '', err: `${spec} - no such file(s).` }
          writeFileSync(args[args.indexOf('-o') + 1], revs[spec])
          return { ok: true, out: '', err: '' }
        }
        if (cmd === 'change') return { ok: true, out: 'Change 44 created.', err: '' }
        return { ok: true, out: '', err: '' }
      }
    const said = (text: string) => ({ changes: [], messages: [{ role: 'user', text, tools: [] }] }) as unknown as Task
    const ok = await cherryPickP4(root, target, said('把 CL 1259263 cherry-pick 到 Dev'), '1259263', p4)
    assert.equal(ok.ok, true, ok.info)
    assert.equal(
      readFileSync(path.join(target, 'Src/a.lua'), 'utf8'),
      'ONE\ntwo\nthree\nfour\nFIVE\n',
      '子流提交的改动合进目标，目标原有差异保留',
    )
    assert.ok(
      calls.some((c) => c[0] === 'dst' && c[1] === 'delete' && c.at(-1)!.endsWith(path.join('Src', 'gone.lua'))),
      '删除的文件在目标里也删',
    )
    assert.ok(!calls.some((c) => ['integrate', 'copy', 'merge', 'submit'].includes(c[1])), '不跑流间集成，不 submit')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

/** 建一个 main + release 两条分支的仓库：release 上先改过 a.txt，用来和 main 的提交撞冲突 */
function conflictRepo(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  sh(dir, 'init', '-q', '-b', 'main')
  sh(dir, 'config', 'user.name', 't')
  sh(dir, 'config', 'user.email', 't@t')
  commit(dir, 'a.txt', 'a\n', 'base')
  writeFileSync(path.join(dir, 'Hero.uasset'), Buffer.from([1, 0, 1]))
  commit(dir, 'Logo.png', 'png-base', 'assets')
  sh(dir, 'branch', 'release')
  return dir
}

test('cherry-pick（Git）：代码冲突停在那个提交上交给 Agent 解，解完 resume 接着搬完剩下的', async () => {
  const dir = conflictRepo('ap-pick-conflict-')
  try {
    sh(dir, 'checkout', '-q', 'release')
    commit(dir, 'a.txt', 'release\n', 'release change')
    sh(dir, 'checkout', '-q', 'main')
    const mine = commit(dir, 'a.txt', 'mine\n', 'my fix')
    const next = commit(dir, 'b.txt', 'b\n', 'my second')
    const task = taskOf(['a.txt', 'b.txt'])
    const r = await cherryPickGit(dir, 'release', task, [mine, next])
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /有代码冲突[\s\S]*a\.txt[\s\S]*resume: true/)
    const at = /目录：(.+)/.exec(r.info)?.[1]?.trim() ?? ''
    assert.ok(at && at.startsWith(process.env.AGENT_PANEL_DATA!), '目标分支没检出时在数据目录里开工作目录')
    assert.match(readFileSync(path.join(at, 'a.txt'), 'utf8'), /<<<<<<<[\s\S]*>>>>>>>/, '冲突留在文件里给 Agent 解')
    assert.equal(sh(dir, 'branch', '--show-current'), 'main', '不动当前目录')
    // 没解完就 resume：标记还在，不接着搬
    const early = await cherryPickGit(dir, 'release', task, [], { resume: true })
    assert.equal(early.ok, false)
    assert.match(early.info, /还有冲突标记/)
    // 冲突没解完时再发起新的搬运：提示先解完再 resume
    const again = await cherryPickGit(dir, 'release', task, [mine])
    assert.equal(again.ok, false)
    assert.match(again.info, /resume: true/)
    // Agent 解掉冲突后接着搬：两个提交都到了 release 上，面板开的工作目录删掉
    writeFileSync(path.join(at, 'a.txt'), 'release\nmine\n')
    const done = await cherryPickGit(dir, 'release', task, [], { resume: true })
    assert.equal(done.ok, true, done.info)
    assert.equal(sh(dir, 'show', 'release:a.txt'), 'release\nmine')
    assert.equal(sh(dir, 'show', 'release:b.txt'), 'b')
    assert.equal(sh(dir, 'log', '-1', '--format=%s', 'release'), 'my second')
    assert.ok(!existsSync(at), '搬完删掉面板开的工作目录')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cherry-pick（Git）：资源文件冲突不解冲突，直接用搬过去的版本覆盖，一路搬完', async () => {
  const dir = conflictRepo('ap-pick-asset-')
  try {
    sh(dir, 'checkout', '-q', 'release')
    commit(dir, 'Logo.png', 'png-release', 'release logo')
    writeFileSync(path.join(dir, 'Hero.uasset'), Buffer.from([1, 0, 2]))
    sh(dir, 'commit', '-q', '-am', 'release hero')
    sh(dir, 'checkout', '-q', 'main')
    writeFileSync(path.join(dir, 'Hero.uasset'), Buffer.from([1, 0, 3]))
    const mine = commit(dir, 'Logo.png', 'png-mine', 'my assets')
    const r = await cherryPickGit(dir, 'release', taskOf(['Logo.png', 'Hero.uasset']), [mine], {
      exts: ['.png'],
    })
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /已把 1 个提交[\s\S]*直接用搬过去的版本覆盖[\s\S]*Logo\.png/)
    assert.match(r.info, /Hero\.uasset/, '清单外的二进制也按资源文件处理')
    assert.equal(sh(dir, 'show', 'release:Logo.png'), 'png-mine')
    assert.deepEqual([...execFileSync('git', ['show', 'release:Hero.uasset'], { cwd: dir })], [1, 0, 3])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：和目标撞在一起时不撤回，冲突标记写进目标文件、照样打开在 pending 里，留给用户解决', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    writeFileSync(path.join(root, 'src/a.lua'), 'one\nFIVE\n')
    // 目标里同一行也改过：合不上
    writeFileSync(path.join(target, 'src/a.lua'), 'one\nfive-target\n')
    const calls: string[][] = []
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args) => {
        calls.push([cwd === target ? 'dst' : 'src', ...args])
        const opened = opens(args)
        if (opened) return opened
        const [cmd] = args.filter((x) => x !== '-ztag')
        if (cmd === 'opened') return { ok: true, out: '... depotFile //d/src/a.lua\n... action edit', err: '' }
        if (cmd === 'where')
          return { ok: true, out: `... path ${path.join(root, args.at(-1)!.replace('//d/', ''))}`, err: '' }
        if (cmd === 'print') {
          writeFileSync(args[args.indexOf('-o') + 1], 'one\nfive\n')
          return { ok: true, out: '', err: '' }
        }
        if (cmd === 'change') return { ok: true, out: 'Change 43 created.', err: '' }
        return { ok: true, out: '', err: '' }
      }
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /a\.lua（编辑，有冲突）[\s\S]*把冲突解掉/)
    assert.match(readFileSync(path.join(target, 'src/a.lua'), 'utf8'), /<<<<<<< target[\s\S]*FIVE[\s\S]*>>>>>>> mine/)
    assert.ok(
      calls.some((c) => c[0] === 'dst' && c[1] === 'edit'),
      '冲突的文件也打开在目标的 pending 里',
    )
    assert.ok(!calls.some((c) => c.includes('submit')), '不 submit')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：.uasset 这类二进制不按行合：目标没动过就直接换成这次的，目标也改过就用这次的覆盖，全程不调 git', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  const base = Buffer.from([0x9e, 0x2a, 0x83, 0xc1, 0, 0, 1, 2])
  const mine = Buffer.from([0x9e, 0x2a, 0x83, 0xc1, 0, 0, 7, 7])
  // 没有 git 也要能搬：P4 项目的 cherry-pick 不该跑 git
  const savedPath = process.env.PATH
  try {
    mkdirSync(path.join(root, 'Content'))
    mkdirSync(path.join(target, 'Content'))
    writeFileSync(path.join(root, 'Content/A.uasset'), mine)
    writeFileSync(path.join(root, 'Content/B.uasset'), mine)
    writeFileSync(path.join(target, 'Content/A.uasset'), base)
    writeFileSync(path.join(target, 'Content/B.uasset'), Buffer.from([0x9e, 0x2a, 0, 5]))
    const calls: string[][] = []
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args) => {
        calls.push([cwd === target ? 'dst' : 'src', ...args])
        const opened = opens(args)
        if (opened) return opened
        const [cmd] = args.filter((x) => x !== '-ztag')
        if (cmd === 'opened')
          return {
            ok: true,
            out: '... depotFile //d/Content/A.uasset\n... action edit\n\n... depotFile //d/Content/B.uasset\n... action edit',
            err: '',
          }
        if (cmd === 'where')
          return { ok: true, out: `... path ${path.join(root, args.at(-1)!.replace('//d/', ''))}`, err: '' }
        if (cmd === 'print') {
          writeFileSync(args[args.indexOf('-o') + 1], base)
          return { ok: true, out: '', err: '' }
        }
        if (cmd === 'change') return { ok: true, out: 'Change 44 created.', err: '' }
        return { ok: true, out: '', err: '' }
      }
    process.env.PATH = ''
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    process.env.PATH = savedPath
    assert.equal(r.ok, true, r.info)
    assert.ok(readFileSync(path.join(target, 'Content/A.uasset')).equals(mine), '目标没动过：直接是这次的版本')
    assert.match(r.info, /A\.uasset（编辑）/)
    assert.match(r.info, /资源文件和目标冲突[\s\S]*B\.uasset/)
    assert.doesNotMatch(r.info, /git merge-file/)
    assert.ok(readFileSync(path.join(target, 'Content/B.uasset')).equals(mine), '两边都改过：用这次的覆盖目标')
    assert.ok(calls.some((c) => c[0] === 'dst' && c[1] === 'edit' && c.at(-1)!.endsWith('B.uasset')))
  } finally {
    process.env.PATH = savedPath
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick 多个目标（Git）：没写 targets 搬到全部，写了只搬那几个；目标列表调用时现读', async () => {
  const { cherryPickFor } = await import('./cherry-pick.ts')
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-pick-multi-'))
  try {
    sh(dir, 'init', '-q', '-b', 'main')
    // 面板跑 git cherry-pick 时用仓库自己的身份：CI 上没有全局身份
    sh(dir, 'config', 'user.name', 't')
    sh(dir, 'config', 'user.email', 't@t')
    commit(dir, 'a.txt', 'a\n', 'base')
    sh(dir, 'branch', 'release')
    sh(dir, 'branch', 'hotfix')
    const mine = commit(dir, 'a.txt', 'a\nmine\n', 'my fix')
    const task = {
      ...taskOf(['a.txt']),
      messages: [
        { role: 'user', text: '把这个 cherry-pick 过去' },
        { role: 'agent', tools: [{ kind: 'edit', label: 'a.txt' }] },
      ],
    } as unknown as Task
    let targets = ['release', 'hotfix']
    const pick = (await cherryPickFor(
      dir,
      dir,
      async () => targets,
      () => task,
    ))!
    const both = await pick({ commits: [mine] })
    assert.equal(both.ok, true, both.info)
    assert.match(both.info, /2 个目标[\s\S]*【release】[\s\S]*【hotfix】/)
    for (const b of ['release', 'hotfix']) assert.equal(sh(dir, 'log', '--format=%s', '-1', b), 'my fix')

    const next = commit(dir, 'a.txt', 'a\nmine\nmore\n', 'more')
    const only = await pick({ commits: [next], targets: ['hotfix'] })
    assert.equal(only.ok, true, only.info)
    assert.equal(sh(dir, 'log', '--format=%s', '-1', 'hotfix'), 'more')
    assert.equal(sh(dir, 'log', '--format=%s', '-1', 'release'), 'my fix', '没点到的目标不动')

    const outside = await pick({ commits: [next], targets: ['dev'] })
    assert.equal(outside.ok, false)
    assert.match(outside.info, /不是项目设置的 cherry-pick 目标/)

    // 用户后来说的话里没有搬的意思：没要求过的这一批先问，同意了才搬；同一批重搬、解完冲突接着搬不再问
    ;(task.messages as unknown[]).push(...['a', 'b', 'c'].map((text) => ({ role: 'user', text })))
    const cards: { what: string; targets: string[] }[] = []
    const ask = (ok: boolean) => async (info: (typeof cards)[0]) => {
      cards.push(info)
      return { ok, info: ok ? '（用户同意时补充：搬吧）' : '用户没有同意 cherry-pick' }
    }
    assert.match((await pick({ commits: [next], targets: ['release'] })).info, /用户最近没有要求/, '弹不了卡的照旧拒绝')
    const no = await pick({ commits: [next], targets: ['release'] }, ask(false))
    assert.match(no.info, /没有同意/)
    assert.equal(sh(dir, 'log', '--format=%s', '-1', 'release'), 'my fix', '没同意不动目标')
    assert.deepEqual(cards[0]!.targets, ['release'])
    assert.match(cards[0]!.what, /^[0-9a-f]+ more$/, '卡上写清是哪个提交')
    const yes = await pick({ commits: [next], targets: ['release'] }, ask(true))
    assert.equal(yes.ok, true, yes.info)
    assert.match(yes.info, /用户同意时补充：搬吧/)
    await pick({ commits: [next], targets: ['release'] }, ask(true))
    await pick({ resume: true }, ask(true))
    assert.equal(cards.length, 2, '同意过的这一批不再问')

    targets = []
    assert.match((await pick({ commits: [next] })).info, /没有设置 cherry-pick 目标/, '设置里删光了下一次就不搬')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const BASE5 = 'one\ntwo\nthree\nfour\nfive\n'

/**
 * 目标工作区没同步过的文件（库里有 #1、没有 have 记录）：真 p4 对它 edit 只打「file(s) not on client」警告、退出码 0，
 * 以前当成搬好了，内容写进本地、changelist 却是空的（用户 2026-12-21 报）
 */
const unsyncedP4 = (root: string, target: string, head: string, opts: { syncWorks?: boolean } = {}) => {
  const calls: string[][] = []
  let synced = false
  const open = new Map<string, string>()
  const p4 =
    (cwd: string): P4Run =>
    async (args, stdin) => {
      const side = cwd === target ? 'dst' : 'src'
      calls.push([side, ...args, ...(stdin ? [stdin] : [])])
      const [cmd] = args.filter((x) => x !== '-ztag')
      if (cmd === 'opened') return { ok: true, out: '... depotFile //d/src/a.lua\n... action edit', err: '' }
      if (cmd === 'where')
        return { ok: true, out: `... path ${path.join(root, args.at(-1)!.replace('//d/', ''))}`, err: '' }
      if (cmd === 'print') {
        // 来源打开前的 have 版本；目标库里的最新版
        writeFileSync(args[args.indexOf('-o') + 1], side === 'src' ? BASE5 : head)
        return { ok: true, out: '', err: '' }
      }
      if (cmd === 'sync') {
        synced = opts.syncWorks !== false
        return { ok: true, out: '', err: '' }
      }
      if (cmd === 'edit') {
        if (!synced) return { ok: true, out: '', err: `${args.at(-1)} - file(s) not on client.` }
        open.set(args.at(-1)!, args[args.indexOf('-c') + 1])
        return { ok: true, out: '', err: '' }
      }
      if (cmd === 'fstat' && side === 'dst') {
        const ch = open.get(args.at(-1)!)
        const have = synced ? '\n... haveRev 1' : ''
        return {
          ok: true,
          out: `... headRev 1\n... headAction branch${have}${ch ? `\n... action edit\n... change ${ch}` : ''}`,
          err: '',
        }
      }
      if (cmd === 'change') return { ok: true, out: args.includes('-d') ? '' : 'Change 52 created.', err: '' }
      return { ok: true, out: '', err: '' }
    }
  return { p4, calls }
}

test('cherry-pick（P4）：目标没同步过的文件先 sync -k 记成库里那一版再 edit，真的打开在新 changelist 里才算搬好', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\n')
    writeFileSync(path.join(target, 'src/a.lua'), 'ONE\ntwo\nthree\nfour\nfive\n')
    const { p4, calls } = unsyncedP4(root, target, 'ONE\ntwo\nthree\nfour\nfive\n')
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /changelist 52 里搬好 1 个文件/)
    assert.equal(readFileSync(path.join(target, 'src/a.lua'), 'utf8'), 'ONE\ntwo\nthree\nfour\nFIVE\n')
    const sync = calls.findIndex((c) => c[0] === 'dst' && c[1] === 'sync')
    assert.ok(sync >= 0 && calls[sync].includes('-k'), '只改 have 记录，不动本地文件')
    assert.ok(calls[sync].at(-1)!.endsWith('#1'), '记成库里最新的那一版')
    assert.ok(sync < calls.findIndex((c) => c[0] === 'dst' && c[1] === 'edit'), '先 sync -k 再 edit')

    // 以前搬过一次、内容已经写进本地却没打开的：再搬一次把它补进 changelist
    const again = unsyncedP4(root, target, 'ONE\ntwo\nthree\nfour\nfive\n')
    const r2 = await cherryPickP4(root, target, taskOf([]), '8', again.p4)
    assert.equal(r2.ok, true, r2.info)
    assert.match(r2.info, /搬好 1 个文件/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：p4 edit 退出码 0 但文件没打开时不写目标文件、报没搬成，并删掉空 changelist', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\n')
    writeFileSync(path.join(target, 'src/a.lua'), BASE5)
    const { p4, calls } = unsyncedP4(root, target, BASE5, { syncWorks: false })
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    assert.equal(r.ok, false, r.info)
    assert.match(r.info, /没把它打开（.*not on client/)
    assert.match(r.info, /空 changelist 52 已经删掉/)
    assert.equal(readFileSync(path.join(target, 'src/a.lua'), 'utf8'), BASE5, '没打开就不写')
    assert.ok(calls.some((c) => c[0] === 'dst' && c[1] === 'change' && c.includes('-d')))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：目标没同步过、本地又和库里对不上的文件不猜，跳过并说清楚', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    mkdirSync(path.join(root, 'src'))
    mkdirSync(path.join(target, 'src'))
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\n')
    writeFileSync(path.join(target, 'src/a.lua'), 'local only\ntwo\nthree\nfour\nfive\n')
    const { p4, calls } = unsyncedP4(root, target, BASE5)
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    assert.equal(r.ok, false, r.info)
    assert.match(r.info, /没同步过这个文件.*对不上/)
    assert.equal(readFileSync(path.join(target, 'src/a.lua'), 'utf8'), 'local only\ntwo\nthree\nfour\nfive\n')
    assert.ok(!calls.some((c) => c[0] === 'dst' && (c[1] === 'sync' || c[1] === 'change')), '目标没动')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('cherry-pick（P4）：目标目录没有 p4config.txt 时按根目录认出工作区、建好文件再搬；合并过的 .lua 提醒重编 .luac', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ap-pick-src-'))
  const target = mkdtempSync(path.join(tmpdir(), 'ap-pick-dst-'))
  try {
    for (const d of [root, target]) mkdirSync(path.join(d, 'src'))
    writeFileSync(path.join(root, 'src/a.lua'), 'one\ntwo\nthree\nfour\nFIVE\n')
    writeFileSync(path.join(root, 'src/a.luac'), 'new\0')
    writeFileSync(path.join(target, 'src/a.lua'), 'ONE\ntwo\nthree\nfour\nfive\n')
    writeFileSync(path.join(target, 'src/a.luac'), 'target\0')
    const cfg = path.join(target, 'p4config.txt')
    const opens = p4Opens()
    const p4 =
      (cwd: string): P4Run =>
      async (args) => {
        // 目标目录里不带 -c 时，p4 只有靠 p4config.txt 才认得出工作区
        const own = args[0] === '-c' ? args[1] : cwd === root ? 'ws.src' : existsSync(cfg) ? 'ws.dst' : ''
        const rest = args[0] === '-c' ? args.slice(2) : args
        const [cmd] = rest.filter((x) => x !== '-ztag')
        const ok = (out = '') => ({ ok: true, out, err: '' })
        if (cmd === 'info')
          return ok(
            `... userName me\n... clientName ${own || '*unknown*'}\n... clientHost PC${own ? `\n... clientRoot ${cwd}` : ''}`,
          )
        if (cmd === 'set') return ok('P4CONFIG=p4config.txt')
        if (cmd === 'clients')
          return ok(
            `... client ws.src\n... Root ${root}\n... Host PC\n\n... client ws.dst\n... Root ${target}\n... Host pc`,
          )
        if (cwd === target && own !== 'ws.dst') return { ok: false, out: '', err: "Client 'PC' unknown" }
        if (cmd === 'opened')
          return ok(['a.lua', 'a.luac'].map((f) => `... depotFile //d/src/${f}\n... action edit`).join('\n\n'))
        if (cmd === 'where') return ok(`... path ${path.join(root, rest.at(-1)!.replace('//d/', ''))}`)
        if (cmd === 'print') {
          writeFileSync(rest[rest.indexOf('-o') + 1]!, rest.at(-1)!.includes('luac') ? 'old\0' : BASE5)
          return ok()
        }
        if (cmd === 'change') return ok('Change 61 created.')
        return opens(rest) ?? ok()
      }
    const r = await cherryPickP4(root, target, taskOf([]), '8', p4)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /changelist 61 里搬好 2 个文件/)
    assert.match(r.info, /工作区「ws\.dst」，已经建好/)
    assert.equal(readFileSync(cfg, 'utf8').trim(), 'P4CLIENT=ws.dst')
    assert.match(r.info, /1 个编译产物和目标里的源文件对不上[\s\S]*src\/a\.luac（源文件 src\/a\.lua）[\s\S]*重新编译/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})
