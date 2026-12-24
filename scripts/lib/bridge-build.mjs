// 把 server/external/bridge/main.ts 打成一个不依赖面板的单文件 mount/bridge.mjs（ADR 0114）。
// 出包（scripts/package.mjs）和从源码运行（server/external/bridge/source.ts）用同一份打法
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '../..')

export async function buildBridge() {
  const r = await build({
    entryPoints: [path.join(root, 'server/external/bridge/main.ts')],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    // command 写的是面板自己的 node，但用户可能把配置拿到别的机器上用旧一点的
    target: 'node18',
    charset: 'utf8',
    legalComments: 'none',
  })
  return (
    '// Agent 面板的转接程序：由各 Agent 的 MCP 配置拉起，面板每次启动会换成最新的，不要手改\n' + r.outputFiles[0].text
  )
}
