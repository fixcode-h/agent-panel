/**
 * 只给 19-crash-guard.mjs 用：装进真服务端进程，照控制文件里写的名字造一处「没人接住的错误」。
 * 产品代码里不留测试入口，经 NODE_OPTIONS 的 --import 带进去；服务起的子进程（假 CLI）也会加载到这里，所以只认服务端自己。
 */
import { spawn } from 'node:child_process'
import { createWriteStream, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'

const file = process.env.FAULT_INJECT_FILE

const FAULTS = {
  // 三种「外面的东西不对」：都不接 error 事件
  spawn: () => void spawn('no-such-program-for-test'),
  connect: () => void net.connect(1, '127.0.0.1'),
  disk: () => void createWriteStream('/dev/full').write('x'),
  // 程序自己的错误
  throw: () => {
    throw new TypeError('测试用的程序错误')
  },
}

if (file && /server[\\/]index\.ts$/.test(process.argv[1] ?? ''))
  setInterval(() => {
    let name
    try {
      name = readFileSync(file, 'utf8').trim()
      rmSync(file)
    } catch {
      // 还没有要造的错误
      return
    }
    FAULTS[name]?.()
  }, 20).unref()
