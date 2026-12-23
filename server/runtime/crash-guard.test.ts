/** 退出前的收拾：顺序、限时、哪一步坏了都得退。写盘的效果见 scripts/e2e/19-crash-guard.mjs */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const dir = mkdtempSync(path.join(tmpdir(), 'crash-guard-'))
process.env.AGENT_PANEL_APP_DIR = dir
const { windDown } = await import('./crash-guard.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('收拾的顺序：先写盘再停，停不下来就强杀，最后再写一次；前面的出错不耽误后面', async () => {
  const did: string[] = []
  await windDown(
    {
      save: async () => {
        did.push('save')
        throw new Error('盘满了')
      },
      stop: () => {
        did.push('stop')
        return new Promise(() => {})
      },
      kill: () => void did.push('kill'),
    },
    10,
  )
  assert.deepEqual(did, ['save', 'stop', 'kill', 'save'])
})

/** 在子进程里跑一段装好兜底的代码，返回退出码和 stderr；15 秒还没退就杀掉（退出码是 null） */
async function run(code: string) {
  const mod = pathToFileURL(path.join(import.meta.dirname, 'crash-guard.ts')).href
  const head = `const { installCrashGuard, onFatalExit } = await import(${JSON.stringify(mod)}); installCrashGuard()\n`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', head + code], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
  const guard = setTimeout(() => child.kill('SIGKILL'), 15_000)
  const [exit] = await once(child, 'close')
  clearTimeout(guard)
  return { exit, stderr }
}

test('写盘卡住、退出途中又出错，也在几秒内以非 0 退出', async () => {
  const { exit, stderr } = await run(`
    onFatalExit({ save: () => new Promise(() => {}), stop: async () => {}, kill() {} })
    process.on('exit', () => { throw new Error('exit 监听也坏了') })
    setInterval(() => { throw new TypeError('程序错误') }, 50)
  `)
  assert.equal(exit, 1)
  // 托盘弹窗只显示最后 8 行：原因要在里面
  assert.match(stderr.trim().split('\n').slice(-8).join('\n'), /面板出错退出：TypeError: 程序错误/)
})

test('还没启动完就出错：读不了文件也要退，不能留下一个没在服务的空进程', async () => {
  const { exit, stderr } = await run(`
    setInterval(() => {}, 1000)
    const { readFileSync } = await import('node:fs')
    readFileSync('/no-such-dir/settings.json')
  `)
  assert.equal(exit, 1)
  assert.match(stderr, /面板出错退出：Error: ENOENT/)
})
