#!/usr/bin/env node
// 界面检查用的假 gh：只做账号授权那几条命令（状态、浏览器授权、退出），登录状态记在用户目录的一个文件里。
// 不联网，也不给令牌（auth token 直接失败），面板不会拿它去请求 GitHub
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const state = path.join(homedir(), '.fake-gh-user')
const user = () => (existsSync(state) ? readFileSync(state, 'utf8').trim() : '')

if (args[0] === '--version') {
  console.log('gh version 2.60.0 (2026-01-01)')
} else if (args[0] === 'auth' && args[1] === 'status') {
  if (!user()) {
    console.error('You are not logged into any GitHub hosts. To log in, run: gh auth login')
    process.exit(1)
  }
  console.log(`github.com\n  ✓ Logged in to github.com account ${user()} (keyring)`)
} else if (args[0] === 'auth' && args[1] === 'login' && args.includes('--web')) {
  // 和真的一样：先给一次性授权码，等回车，再等「浏览器里」完成
  console.error('! First copy your one-time code: ABCD-1234')
  console.error('Press Enter to open https://github.com/login/device in your browser...')
  await new Promise((ok) => process.stdin.once('data', ok))
  await new Promise((ok) => setTimeout(ok, 2500))
  writeFileSync(state, 'demo-user\n')
  console.error('✓ Authentication complete.\n✓ Logged in as demo-user')
  process.exit(0)
} else if (args[0] === 'auth' && args[1] === 'logout') {
  rmSync(state, { force: true })
  console.error('✓ Logged out of github.com account demo-user')
} else {
  console.error(`fake gh: 不支持的命令 ${args.join(' ')}`)
  process.exit(1)
}
