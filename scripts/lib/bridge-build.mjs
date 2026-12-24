// 把挂载目录里那两个程序打成不依赖面板的单文件：转接程序 mount/bridge.mjs（ADR 0114）、钩子程序 mount/hook.mjs（ADR 0115）。
// 出包（scripts/package.mjs）和从源码运行（server/external/bridge/source.ts、hook/source.ts）用同一份打法
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '../..')

async function bundle(entry, what) {
  const r = await build({
    entryPoints: [path.join(root, entry)],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    // command 写的是面板自己的 node，但用户可能把配置拿到别的机器上用旧一点的；钩子写的就是 PATH 里的 node
    target: 'node18',
    charset: 'utf8',
    legalComments: 'none',
  })
  return `// Agent 面板的${what}，面板每次启动会换成最新的，不要手改\n${r.outputFiles[0].text}`
}

export const buildBridge = () => bundle('server/external/bridge/main.ts', '转接程序：由各 Agent 的 MCP 配置拉起')
export const buildHook = () => bundle('server/external/hook/main.ts', '钩子程序：由各 Agent 的钩子配置启动')
