/**
 * 开机自动启动（ADR 0114）：Windows 的启动项用假的 reg 走一遍。真的注册表在云端测不到，
 * 假的照 reg.exe 的样子回：export 写 UTF-16 的文件，query 按行输出。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import type { RunReg } from '../exec/registry.ts'
import { windowsAutostart } from './windows.ts'

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const APPROVED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
const DIR = 'D:\\工具 箱\\Agent 面板'
const COMMAND = `"${DIR}\\AgentPanel.exe" --startup`

function fakeReg(o: { drop?: boolean } = {}) {
  const run = new Map<string, string>()
  const approved = new Map<string, string>()
  const of = (key: string) => (key === RUN ? run : key === APPROVED ? approved : assert.fail(`不该动 ${key}`))
  const reg: RunReg = async ([verb, key, ...rest]) => {
    const values = of(key)
    const name = rest[rest.indexOf('/v') + 1]
    const ok = (stdout = '') => ({ code: 0, stdout })
    const missing = { code: 1, stdout: '' }
    if (verb === 'export') {
      const line = ([k, v]: [string, string]) => `"${k}"="${v.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      const text = ['Windows Registry Editor Version 5.00', '', `[${key}]`, ...[...values].map(line), ''].join('\r\n')
      writeFileSync(rest[0], `\ufeff${text}`, 'utf16le')
      return ok()
    }
    if (verb === 'query')
      return values.has(name) ? ok(`\n${key}\n    ${name}    REG_BINARY    ${values.get(name)}\n`) : missing
    if (verb === 'delete') return values.delete(name) ? ok() : missing
    assert.equal(verb, 'add')
    if (!o.drop) values.set(name, rest[rest.indexOf('/d') + 1])
    return ok()
  }
  return { reg, run, approved }
}

const panel = (f: ReturnType<typeof fakeReg>, exists = true) =>
  windowsAutostart({ dir: DIR, reg: f.reg, exists: () => exists })

test('打开写一条、关掉删干净；别的程序的启动项不动', async () => {
  const f = fakeReg()
  f.run.set('别的程序', '"C:\\x\\AgentPanel.exe" --startup')
  const p = panel(f)
  assert.deepEqual(await p.state(), { supported: true, on: false })
  await p.set(true)
  assert.equal(f.run.get('AgentPanel'), COMMAND)
  assert.deepEqual(await p.state(), { supported: true, on: true })
  await p.set(false)
  await p.set(false) // 已经关着再关一次不报错
  assert.deepEqual([...f.run.keys()], ['别的程序'])
})

test('启动项指向另一份面板：开关是关着的、写出路径，点开就换成这一份', async () => {
  const f = fakeReg()
  f.run.set('AgentPanel', '"C:\\旧的\\AgentPanel.exe" --startup')
  const p = panel(f)
  assert.deepEqual(await p.state(), { supported: true, on: false, other: 'C:\\旧的\\AgentPanel.exe' })
  await p.set(true)
  assert.equal(f.run.get('AgentPanel'), COMMAND)
  // 大小写和斜杠写法不一样的是同一份
  f.run.set('AgentPanel', `${DIR.toLowerCase().replaceAll('\\', '/')}/agentpanel.exe --startup`)
  assert.equal((await p.state()).on, true)
})

test('在任务管理器里禁用了：显示成关，打开时一起解除', async () => {
  const f = fakeReg()
  f.run.set('AgentPanel', COMMAND)
  f.approved.set('AgentPanel', '020000000000000000000000')
  const p = panel(f)
  assert.equal((await p.state()).on, true, '偶数是没禁用')
  f.approved.set('AgentPanel', '0300000012345678ABCDEF01')
  assert.deepEqual(await p.state(), { supported: true, on: false, disabledBySystem: true })
  await p.set(true)
  assert.equal(f.approved.size, 0)
  assert.equal((await p.state()).on, true)
})

test('写进去又被撤掉要报错；程序目录里没有启动程序时开不了', async () => {
  await assert.rejects(panel(fakeReg({ drop: true })).set(true), /安全软件/)
  const p = panel(fakeReg(), false)
  assert.equal((await p.state()).supported, false)
  await assert.rejects(p.set(true), /AgentPanel\.exe/)
})
