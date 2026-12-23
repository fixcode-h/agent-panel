/**
 * 把面板用到的 p4 命令在真的 p4d 上各跑一遍，收下它们的原样应答（./p4-replies.json，读它走 ./p4-replies.ts）。
 * 重录：npm run test:p4 -- --record；平时 server/vcs/real-p4.test.ts 重跑一遍和存着的比，p4 换了写法就会红。
 *
 * 存进仓库的都是自编的路径和用户名（样例见 ./real-p4.ts）；工作区根换成 {me} {mate}，时间、端口、主机名、版本号换成固定值，
 * 每次录出来逐字节一样才比得了
 */
import path from 'node:path'
import { p4Esc } from '../p4-path.ts'
import type { P4Reply } from './p4-replies.ts'
import { startP4Sample, type P4Result, type P4Ws } from './real-p4.ts'

/** 面板各处问 fstat 时要的字段（p4-plan.ts、pending-p4.ts、status.ts），录的时候照用 */
const PLAN = 'clientFile,headAction,headType,headRev,haveRev,action,otherOpen'
const PENDING =
  'clientFile,depotFile,action,change,headRev,haveRev,unresolved,headType,type,otherOpen,otherOpen0,otherOpen1,otherOpen2'

const TIME = '1766000000'

/** 每次都不一样的东西换成固定值：不换的话重录一次整份都是差异 */
function stable(text: string, base: string, port: string) {
  return (
    text
      .replaceAll(port, '127.0.0.1:1666')
      .replace(new RegExp(`${base}/(me|mate|out)\\b`, 'g'), '{$1}')
      .replaceAll(base, '{base}')
      .replace(/^(\.\.\. (?:time|headTime|headModTime|Update|Access)\d* )\d+$/gm, `$1${TIME}`)
      .replace(/^(\.\.\. clientHost ).*$/gm, '$1devbox')
      .replace(/^(\.\.\. serverVersion ).*$/gm, '$1P4D/LINUX26X86_64/2025.1/0 (2025/01/01)')
      .replace(/^(\.\.\. (?:tzoffset|serverAddress|serverDate|serverUptime|clientAddress|peerAddress) ).*$/gm, '$1-')
      // 2025.1 的 info 末尾带一段网络和内存的统计，每次都不一样，面板也不看
      .replace(/^\.\.\. memoryManager [\s\S]*/m, '')
      .replace(/\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d/g, '2026/12/01 10:00:00')
      .replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+ [+-]?\d{4}/g, '2026-12-01 10:00:00.000000000 0000')
  )
}

export async function recordP4(): Promise<Record<string, P4Reply>> {
  const { p4, me, mate, project } = await startP4Sample()
  const got: Record<string, P4Reply> = {}
  const keep = (name: string, args: string[], r: P4Result) => {
    if (got[name]) throw new Error(`录了两次：${name}`)
    const fix = (s: string) => stable(s, p4.base, p4.port)
    got[name] = { args: args.map(fix), code: r.code ?? -1, out: fix(r.out), err: fix(r.err) }
  }
  const rec = (name: string, args: string[], ws: P4Ws = me, input?: string) => keep(name, args, ws.p4(args, input))
  const g = (f: string) => p4Esc(me.at(`Game/${f}`))
  const made = (text: string) => /Change (\d+) created/.exec(text)![1]!
  try {
    // 本机设置、工作区
    rec('set.config', ['set', '-q', 'P4CONFIG'])
    rec('set', ['set', '-q'])
    rec('info', ['-ztag', 'info'])
    rec('info.no-client', ['-c', 'nobody', '-ztag', 'info'])
    rec('clients', ['-ztag', 'clients', '-u', 'me'])
    rec('client.no-stream', ['-F', '%Stream%', '-ztag', 'client', '-o'])
    rec('where.dir', ['-ztag', 'where', `${p4Esc(project)}/...`])
    rec('where.outside', ['where', path.join(p4.base, 'elsewhere', '...')])

    // 什么都没打开
    rec('opened.none', ['-ztag', 'opened', '-c', 'default'])
    rec('fstat.none-opened', ['-ztag', 'fstat', '-Ro', '-T', PENDING, `${p4Esc(project)}/...`])
    rec('have', ['-F', '%path%', '-ztag', 'have', `${p4Esc(project)}/Script/...`])
    // 不带 -ztag 时一行都没有、退出码还是 0
    rec('have.no-ztag', ['-F', '%path%', 'have', `${p4Esc(project)}/Script/...`])

    // 签出、新加
    rec('edit', ['edit', '-c', 'default', g('Source/Hero.cpp')])
    rec('edit.already', ['edit', '-c', 'default', g('Source/Hero.cpp')])
    rec('edit.missing', ['edit', '-c', 'default', g('None.cpp')])
    mate.must(['edit', p4Esc(mate.at('Game/Source/Hero.h'))])
    rec('edit.others', ['edit', '-c', 'default', g('Source/Hero.h')])
    me.write('Game/Source/New@1.cpp', 'int n;\n')
    const fresh = me.at('Game/Source/New@1.cpp')
    rec('add.wildcards', ['add', '-c', 'default', fresh])
    rec('add', ['add', '-f', '-c', 'default', fresh])
    rec('add.already', ['add', '-f', '-c', 'default', fresh])
    rec('add.existing', ['add', '-c', 'default', me.at('Game/Script/main.lua')])
    // 只能一个人签出的资源（+l），同事拿着
    mate.must(['edit', '-t', 'binary+l', p4Esc(mate.at('Game/Content/Hero.uasset'))])
    mate.must(['submit', '-d', '资源改成只能一个人签出'])
    me.must(['sync', '-q', g('Content/Hero.uasset')])
    mate.must(['edit', p4Esc(mate.at('Game/Content/Hero.uasset'))])
    rec('edit.locked', ['edit', '-c', 'default', g('Content/Hero.uasset')])
    const files = ['Source/Hero.cpp', 'Source/Hero.h', 'Script/main.lua', 'Content/Hero.uasset', 'None.cpp'].map(g)
    rec('fstat', ['-ztag', 'fstat', '-T', PLAN, ...files, path.join(p4.base, 'elsewhere', 'a.cpp')])
    // 同事提交了：本地落后
    mate.write('Game/Content/Hero.uasset', Buffer.from([1, 0, 2]))
    mate.must(['submit', '-d', '同事改了资源\n\n第二段：说明\n'])
    rec('fstat.behind', ['-ztag', 'fstat', '-T', PLAN, g('Content/Hero.uasset')])
    rec('edit.behind', ['edit', '-c', 'default', g('Content/Hero.uasset')])

    // 改了内容再看差异：CRLF 的文件、名字里带「 - 」的（Windows 上复制出来的）也各改一行
    me.must(['edit', g('Source/Win.cpp'), g('Script/main - 副本.lua')])
    me.write('Game/Script/main - 副本.lua', 'return 2\n')
    me.write('Game/Source/Hero.cpp', '#include "Hero.h"\n\nint Hp = 120;\nint Mp = 50;\nint Sp = 30;\n')
    me.write('Game/Source/Win.cpp', 'int a;\r\nint c;\r\n')
    rec('diff', ['diff', '-du10', g('Source/Hero.cpp'), g('Source/Win.cpp'), g('Content/Hero.uasset'), p4Esc(fresh)])
    rec('diff.summary', ['diff', '-ds', `${p4Esc(project)}/...`])

    // 变更列表
    const spec = 'Change: new\n\nDescription:\n\t[C++] 血量上限\n\t\n\t第二段：说明\n'
    rec('change.new', ['change', '-i'], me, spec)
    const cl = made(got['change.new']!.out)
    rec('reopen', ['reopen', '-c', cl, g('Source/Hero.cpp'), p4Esc(fresh)])
    rec('reopen.not-opened', ['reopen', '-c', cl, g('Script/main.lua')])
    rec('change.delete-in-use', ['change', '-d', cl])
    const empty = made(me.must(['change', '-i'], 'Change: new\n\nDescription:\n\t空的\n'))
    rec('change.delete', ['change', '-d', empty])
    me.must(['shelve', '-c', cl])
    rec('changes', ['-ztag', 'changes', '-s', 'pending', '-l', '-c', 'me'])
    rec('describe.pending', ['-ztag', 'describe', '-s', cl])
    rec('describe.submitted', ['-ztag', 'describe', '-s', '4'])
    rec('describe.missing', ['-ztag', 'describe', '-s', '999'])
    // 同事先提交、我这边同步过：have 已经等于 head，只多一行空的 unresolved；resolve 完换成 resolved
    mate.must(['edit', p4Esc(mate.at('Game/Script/main - 副本.lua'))])
    mate.write('Game/Script/main - 副本.lua', 'return 9\n')
    mate.must(['submit', '-d', '同事改了副本'])
    rec('sync.opened', ['sync', '-q', g('Script/main - 副本.lua')])
    rec('opened', ['-ztag', 'opened', '-c', cl])
    rec('fstat.opened', ['-ztag', 'fstat', '-Ro', '-T', PENDING, `${p4Esc(project)}/...`])

    // 版本记录、旧版本的内容
    rec('filelog', ['-ztag', 'filelog', '-m', '40', '-l', g('Content/Hero.uasset')])
    rec('print', ['print', '-q', `${g('Source/Hero.cpp')}#have`])
    // 没有这一版时退出码也是 0、stdout 是空的，原因只在 stderr 上
    rec('print.no-revision', ['print', '-q', `${g('Source/Hero.cpp')}#9`])
    rec('print.not-on-client', ['print', '-q', `${p4Esc(fresh)}#have`])
    rec('print.no-file', ['print', '-q', `${g('None.cpp')}#1`])
    rec('print.outside', ['print', '-q', `${path.join(p4.base, 'elsewhere', 'a.cpp')}#have`])

    // 删除、改名、取消
    rec('delete', ['delete', '-k', '-c', cl, g('Script/main.lua')])
    rec('add.marked-delete', ['add', '-c', 'default', me.at('Game/Script/main.lua')])
    rec('edit.marked-delete', ['edit', '-c', 'default', g('Script/main.lua')])
    rec('move', ['move', '-k', g('Source/Hero.cpp'), g('Source/Boss.cpp')])
    rec('move.over', ['move', '-k', g('Source/Boss.cpp'), g('Source/Win.cpp')])
    rec('fstat.moved', [
      '-ztag',
      'fstat',
      '-T',
      'depotFile,movedFile,clientFile,haveRev,action,change',
      g('Source/...'),
    ])
    rec('revert', ['revert', '-k', g('Script/main.lua')])
    rec('revert.not-opened', ['revert', '-k', g('Script/main.lua')])
    rec('sync.record-only', ['sync', '-k', `${g('Content/Hero.uasset')}#3`])

    // 按流建的工作区
    me.must(['depot', '-i'], 'Depot: game\nType: stream\nStreamDepth: //game/1\nMap: game/...\n')
    me.must(
      ['stream', '-i'],
      'Stream: //game/dev\nOwner: me\nName: dev\nParent: none\nType: mainline\nParentView: inherit\nPaths:\n\tshare ...\n',
    )
    const st = p4.workspace('out', { user: 'me', stream: '//game/dev' })
    rec('client.stream', ['-F', '%Stream%', '-ztag', 'client', '-o'], st)

    await p4.down()
    rec('down', ['-ztag', 'info'])
    return got
  } finally {
    await p4.stop()
  }
}
