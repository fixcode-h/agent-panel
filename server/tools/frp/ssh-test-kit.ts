/**
 * frp 单测用的假云服务器：ssh2 自带的 Server，收到的命令交给本机的真 bash 跑，
 * id / sudo / systemctl / journalctl 换成假的。真 sudo 的几种脾气（免密、凭据缓存、-k、-n）假 sudo 照着做，
 * 这样「密码被当成命令执行」这类问题测得出来，不是只核对命令拼成了什么样。
 */
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { newKeyPair } from './keygen.ts'

/** 假 sudo：FAKE_SUDO=free 免密；=password 要密码，对了会留凭据缓存。只有真的要密码时才读标准输入，和真的一样 */
const SUDO = `#!/bin/bash
k=0; n=0
while :; do case "$1" in -k) k=1; shift;; -n) n=1; shift;; -S) shift;; -p) shift 2;; *) break;; esac; done
if [ "$FAKE_SUDO" != free ] && { [ $k = 1 ] || [ ! -f "$FAKE_DIR/ticket" ]; }; then
  [ $n = 1 ] && { echo "sudo: a password is required" >&2; exit 1; }
  IFS= read -r pw
  [ "$pw" = "$FAKE_PW" ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
  [ $k = 1 ] || touch "$FAKE_DIR/ticket"
fi
exec "$@"
`

export interface FakeServer {
  port: number
  dir: string
  /** 收到过的命令 */
  commands: string[]
  /** SFTP 传上来的文件，只放内存 */
  files: Map<string, Buffer>
  /** 命中的命令不回话（登录照常），用来测卡住 */
  hang: RegExp | null
  /** 现在连着几个 */
  online: () => number
  /** 放一个假命令，同名的直接换掉 */
  bin: (name: string, script: string) => Promise<void>
  close: () => Promise<void>
}

export async function fakeServer(o: { password: string; user: 'root' | 'free' | 'password' }): Promise<FakeServer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-fake-ssh-'))
  const binDir = path.join(dir, 'bin')
  await mkdir(binDir)
  const bin = async (name: string, script: string) => {
    await writeFile(path.join(binDir, name), script)
    await chmod(path.join(binDir, name), 0o755)
  }
  await bin('sudo', SUDO)
  await bin('id', `#!/bin/bash\necho ${o.user === 'root' ? 0 : 1000}\n`)
  const env = {
    PATH: `${binDir}:${process.env.PATH}`,
    HOME: dir,
    LANG: 'C',
    FAKE_DIR: dir,
    FAKE_SUDO: o.user,
    FAKE_PW: o.password,
  }
  const conns = new Set<ssh2.Connection>()
  const { private: key } = await newKeyPair()
  const server = new ssh2.Server({ hostKeys: [key] }, (c) => {
    conns.add(c)
    c.on('error', () => {})
    c.on('close', () => conns.delete(c))
    c.on('authentication', (a) =>
      a.method === 'password' && a.password === o.password ? a.accept() : a.reject(['password']),
    )
    c.on('session', (accept) => {
      const session = accept()
      session.on('sftp', (acc) => {
        const f = acc()
        let name = ''
        const ok = (id: number) => f.status(id, 0)
        f.on('OPEN', (id, file) => {
          name = file
          fake.files.set(name, Buffer.alloc(0))
          f.handle(id, Buffer.from('h'))
        })
        f.on('WRITE', (id, _h, at, chunk) => {
          const old = fake.files.get(name)!
          const now = Buffer.alloc(Math.max(old.length, at + chunk.length))
          old.copy(now)
          chunk.copy(now, at)
          fake.files.set(name, now)
          ok(id)
        })
        f.on('FSETSTAT', ok)
        f.on('CLOSE', ok)
      })
      session.on('exec', (acc, _reject, info) => {
        fake.commands.push(info.command)
        const st = acc()
        if (fake.hang?.test(info.command)) return
        const p = spawn('bash', ['-c', info.command], { env, cwd: dir })
        p.stdin.on('error', () => {})
        st.pipe(p.stdin)
        p.stdout.on('data', (d: Buffer) => st.write(d))
        p.stderr.on('data', (d: Buffer) => st.stderr.write(d))
        p.on('close', (code) => {
          st.exit(code ?? 1)
          st.end()
        })
      })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const fake: FakeServer = {
    port: (server.address() as AddressInfo).port,
    dir,
    commands: [],
    files: new Map(),
    hang: null,
    online: () => conns.size,
    bin,
    close: async () => {
      for (const c of conns) c.end()
      server.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
  return fake
}
