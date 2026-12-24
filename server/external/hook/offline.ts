/**
 * 面板没开时的 P4 签出（ADR 0115）：钩子程序自己跑一次 p4 edit，只做最基本的——项目里要改的只读文件。
 * 可写的文件（allwrite 工作区）看不出签没签出，不处理；新建、删除、改名只提醒。
 *
 * 只有用改文件的工具、p4 又明确不让签出时才拦（独占锁着、没登录）：文件是只读的，改也改不动。
 * 命令只提醒：从命令里认的文件不一定准，命令里还可能就有要先跑的（`p4 login && …`）。p4 起不来、没应、服务器连不上一律放行
 */
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { MOUNT_FILES, parseProjects, type HookFormat } from '../../../shared/external/files.ts'
import { HOOK_P4_MS } from '../../../shared/external/hook.ts'
import { nearRoot } from '../../../shared/external/near.ts'
import { nativeTool } from '../../../shared/hooks/native.ts'
import { commandsOf } from '../../../shared/shell/commands.ts'
import { deletionOf } from '../../../shared/shell/deletions.ts'
import { dirsAt, resolveSearchPath } from '../../hooks/shell-dirs.ts'
import { p4ConflictLines, shellWrites } from '../../hooks/shell-write-targets.ts'
import { p4Esc } from '../../vcs/p4-path.ts'
import { p4Why, vcsDown } from '../../vcs/p4-why.ts'
import { readText } from '../bridge/panel.ts'

export interface OfflineIn {
  /** 挂载目录 */
  dir: string
  spec: HookFormat
  native: Record<string, unknown>
  cwd: string
  /** 出了意外（p4 起不来、没应）：记一行 */
  note: (why: string) => void
}

const win = process.platform === 'win32'

const readOnly = (f: string) => {
  const st = statSync(f, { throwIfNoEntry: false })
  return !!st?.isFile() && !(st.mode & 0o200)
}

/** 文件归哪个 P4 项目，返回项目根；不归、或在放临时文件的 .tmp/ 里就没有 */
function p4Roots(dir: string): (file: string) => string | undefined {
  const file = parseProjects(readText(path.join(dir, MOUNT_FILES.projects)))
  const list = file && file !== 'newer' ? file.projects : []
  return (f) => {
    const r = nearRoot(f, list, { win })
    const p = 'many' in r ? r.many.find((x) => x.p4) : 'hit' in r && r.how === 'inside' && r.hit.p4 ? r.hit : undefined
    return p && !/^\.tmp([\\/]|$)/.test(path.relative(p.root, f)) ? p.root : undefined
  }
}

interface Ran {
  /** p4 的原话，写在哪个流的都算 */
  said: string
  /** 没跑成的原因：起不来、到点没应 */
  broken?: string
}

function p4Edit(root: string, files: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const late = { said: '', broken: `${HOOK_P4_MS / 1000} 秒没有应` }
    // 杀不掉的（卡在内核里、公司包了一层的 p4）也不再等：用户的 Agent 停在这里等着
    setTimeout(() => resolve(late), HOOK_P4_MS + 1000)
    execFile(
      'p4',
      ['edit', ...files.map(p4Esc)],
      // 用的是这个 CLI 自己的 P4 设置；p4 在 Unix 上按 PWD 找 .p4config，不看进程的当前目录
      { cwd: root, env: { ...process.env, PWD: root }, timeout: HOOK_P4_MS, killSignal: 'SIGKILL', windowsHide: true },
      (e, out, err) => {
        const said = `${err}\n${out}`
        if (e?.killed) resolve({ ...late, said })
        else if (typeof e?.code === 'string') resolve({ said, broken: `起不来（${e.code}）` })
        else resolve({ said, ...(vcsDown(said) && { broken: '服务器连不上' }) })
      },
    )
  })
}

/** p4 不让签出的原话；「不在库里」「本来就开着」不算 */
const refusal = (said: string) =>
  p4Why(
    said
      .split(/\r?\n/)
      .filter((l) => !/ - (currently )?opened for edit|also opened by|must sync\/resolve/.test(l))
      .join('\n'),
  )

/** 命令里写明要删掉、挪走的（经版本管理删的自己登记过了）。只用来提醒，通配符、脚本里删的认不出就算了 */
const leaving = (command: string, cwd: string) =>
  commandsOf(command).flatMap((c) => {
    const del = deletionOf(c)
    const moves = /^(mv|move|move-item|mi|ren|rename|rename-item|rni)$/.test(c.prog)
    const list = del ? (del.vcs ? [] : del.targets) : moves ? c.args.slice(0, -1) : []
    return list.map((p) => resolveSearchPath(dirsAt(cwd, c).at(-1)!, p))
  })

export async function openOffline(o: OfflineIn): Promise<{ deny?: string; context?: string }> {
  const tool = nativeTool(o.spec, o.native)
  if (tool?.kind !== 'edit' && tool?.kind !== 'shell') return {}
  const command = String(tool.input.command ?? '')
  const rootOf = p4Roots(o.dir)
  const byRoot = new Map<string, string[]>()
  // 命令里自己 p4 edit 的（own）由它自己签
  const named = tool.kind === 'edit' ? tool.paths.map((p) => path.resolve(o.cwd, p)) : shellWrites(command, o.cwd).files
  for (const abs of new Set(named)) {
    const root = rootOf(abs)
    if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), abs])
  }
  const lines: string[] = []
  const refused: string[] = []
  await Promise.all(
    [...byRoot].map(async ([root, files]) => {
      const names = (list: string[]) => list.map((f) => path.relative(root, f).replaceAll('\\', '/')).join('、')
      const fresh = files.filter((f) => !existsSync(f))
      if (fresh.length) lines.push(`新文件写完要自己 p4 add：${names(fresh)}。`)
      const locked = files.filter(readOnly)
      if (!locked.length) return
      const { said, broken } = await p4Edit(root, locked)
      // 看文件变成可写没有，不看退出码：p4 常常退出码 0、什么都没做
      const done = locked.filter((f) => !readOnly(f))
      if (done.length) lines.push(`已经直接 p4 edit 进 default changelist：${names(done)}。`)
      const warn = p4ConflictLines(said)
      if (warn.length) lines.push(`P4 说本地不是最新、或别人也打开着：${warn.join('；')}。没法合并的资源先问用户再改。`)
      if (done.length === locked.length) return
      const left = names(locked.filter(readOnly))
      if (broken) {
        o.note(`p4 edit ${broken}：${p4Why(said)}`)
        lines.push(`${left} 没签出：p4 ${broken}。告诉用户，恢复以后再 p4 edit。`)
      } else if (refusal(said)) refused.push(`${left} 没签出：${refusal(said)}`)
    }),
  )
  if (tool.kind === 'shell') lines.push(...refused.map((x) => `${x}。`))
  else if (refused.length)
    return {
      deny: `【面板】${refused.join('；')}。先请用户打开 Agent 面板，或手动 p4 edit 后再改；用户说不用签出，就去掉只读再改。${lines.join('')}`,
    }
  const goes =
    tool.kind === 'edit'
      ? byRoot.size && /^\*\*\* (Delete File|Move to): /m.test(command)
      : leaving(command, o.cwd).some((f) => rootOf(f) && existsSync(f))
  if (goes) lines.push('删掉、改名的写完要自己登记：p4 delete -k、p4 move -k。')
  return lines.length ? { context: `【面板】Agent 面板没开。${lines.join('')}` } : {}
}
