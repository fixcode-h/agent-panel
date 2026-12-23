/** 单测用的假 P4 工作区：把 ./fake-p4.mjs 放到 PATH 最前面，工作区根里放 .p4config。只在有 sh 的系统上用（Windows 上跳过） */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const noFakeP4 = process.platform === 'win32' ? '假 p4 是 shell 脚本' : false

interface State {
  root: string
  /** 连不上，马上报错 */
  down?: boolean
  /** 收了连接不回话 */
  hang?: boolean
  /** 服务器不分大小写（Windows 上的常见） */
  nocase?: boolean
  /** 'gone'：最新一版是删除 */
  depot: Record<string, 1 | 'gone'>
  opened: Record<string, { action: string; change: string; from?: string; to?: string }>
  calls: string[][]
}

export function fakeP4Workspace() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-panel-fake-p4-')))
  const root = path.join(base, 'ws')
  const bin = path.join(base, 'bin')
  const stateFile = path.join(base, 'state.json')
  for (const d of [root, bin]) mkdirSync(d)
  writeFileSync(path.join(root, '.p4config'), 'P4CLIENT=c\n')
  const cli = fileURLToPath(new URL('./fake-p4.mjs', import.meta.url))
  writeFileSync(path.join(bin, 'p4'), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`)
  chmodSync(path.join(bin, 'p4'), 0o755)
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  process.env.FAKE_P4_STATE = stateFile
  writeFileSync(stateFile, JSON.stringify({ root, depot: {}, opened: {}, calls: [] } satisfies State))

  const state = () => JSON.parse(readFileSync(stateFile, 'utf8')) as State
  const patch = (p: Partial<State>) => writeFileSync(stateFile, JSON.stringify({ ...state(), ...p }))
  const at = (rel: string) => path.join(root, rel)
  return {
    root,
    at,
    patch,
    /** 放一个库里有、没签出的文件 */
    inDepot(...rels: string[]) {
      const { depot } = state()
      for (const rel of rels) {
        mkdirSync(path.dirname(at(rel)), { recursive: true })
        writeFileSync(at(rel), 'old')
        depot[at(rel)] = 1
      }
      patch({ depot })
    },
    /** 打开着的：相对路径 → 「动作@变更列表」（默认列表不写） */
    opened: () =>
      Object.fromEntries(
        Object.entries(state().opened).map(([f, o]) => [
          path.relative(root, f),
          o.change === 'default' ? o.action : `${o.action}@${o.change}`,
        ]),
      ),
    depot: () => state().depot,
    /** 跑过的命令（不算问状态的 fstat） */
    calls: () => state().calls.filter((a) => a[0] !== '-ztag'),
    count: () => state().calls.length,
  }
}
