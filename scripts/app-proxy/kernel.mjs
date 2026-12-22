/**
 * 测试用的真内核（Linux x64）：界面检查和 check-kernel.mjs 用。官方发布页下载、核对 SHA256，放 .tmp/，下过就不再下。
 * 不写假内核：要查的正是「开关关掉、节点断了时内核会不会退回直连」，假的查不出来。
 * 已经有一份时用 AGENT_PANEL_MIHOMO 指过去。升级时和 shared/tools/app-proxy/packages.ts 一起改
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

const VERSION = '1.19.35'
const SHA256 = '798912cbd19709af3851cfa774870c60750f6475d78dbf3379b56c68cd81ed6f'
const root = path.resolve(import.meta.dirname, '../..')

export async function testKernel() {
  if (process.env.AGENT_PANEL_MIHOMO) return process.env.AGENT_PANEL_MIHOMO
  const file = path.join(root, '.tmp', `mihomo-${VERSION}`)
  if (existsSync(file)) return file
  if (process.platform !== 'linux' || process.arch !== 'x64')
    throw new Error('只准备了 Linux x64 的测试内核，别的系统用 AGENT_PANEL_MIHOMO 指到自己的 mihomo')
  const url = `https://github.com/MetaCubeX/mihomo/releases/download/v${VERSION}/mihomo-linux-amd64-compatible-v${VERSION}.gz`
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!r.ok) throw new Error(`下载测试内核失败：HTTP ${r.status} ${url}`)
  const gz = Buffer.from(await r.arrayBuffer())
  const got = createHash('sha256').update(gz).digest('hex')
  if (got !== SHA256) throw new Error(`测试内核的 SHA256 对不上：${got}`)
  mkdirSync(path.dirname(file), { recursive: true })
  // 几个分片并行时可能同时在下：写到自己的临时名，再一次换上
  const tmp = `${file}.${process.pid}`
  writeFileSync(tmp, gunzipSync(gz))
  chmodSync(tmp, 0o755)
  renameSync(tmp, file)
  return file
}
