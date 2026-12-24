// 把 server/mounts/unmount-cli.ts 打成一个不依赖面板的单文件 scripts/unmount-agents.mjs（ADR 0113）：
// 面板运行时把它放进挂载目录，出包时写进 server.mjs，也单独作为 Release 附件。
//   node scripts/gen-unmount.mjs          重新生成
//   node scripts/gen-unmount.mjs --check  只核对是不是最新的（单测 server/mounts/unmount-cli.test.ts 也核对）
// 各 Agent 的配置在哪从 CLI 定义（shared/clis/*.json）取，定义改了也要重新生成
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { format } from 'prettier'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'scripts/unmount-agents.mjs')

function targets() {
  const dir = path.join(root, 'shared/clis')
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')))
    .filter((d) => d.globalDoc)
    .map((d) => ({
      id: d.id,
      name: d.name,
      doc: d.globalDoc,
      pointers: d.mount?.pointers ?? [],
      ...(d.mcpStore && { store: { file: d.mcpStore.file, key: d.mcpStore.key, format: d.mcpStore.format } }),
    }))
}

export async function unmountScriptText() {
  const r = await build({
    entryPoints: [path.join(root, 'server/mounts/unmount-cli.ts')],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    // 用户机器上装的 Node 可能比面板要求的旧
    target: 'node18',
    charset: 'utf8',
    legalComments: 'none',
    define: { __TARGETS__: JSON.stringify(targets()) },
  })
  const head =
    '#!/usr/bin/env node\n' +
    '// Agent 面板的清理脚本：把面板写进各 Agent 配置里的几处全部撤掉。用法：node unmount-agents.mjs [--dry-run] [--force]\n' +
    '// 由 scripts/gen-unmount.mjs 从 server/mounts/unmount-cli.ts 生成，不要手改\n'
  const config = JSON.parse(readFileSync(path.join(root, 'config/.prettierrc.json'), 'utf8'))
  return format(head + r.outputFiles[0].text, { ...config, parser: 'babel' })
}

if (process.argv[1] === import.meta.filename) {
  const text = await unmountScriptText()
  if (!process.argv.includes('--check')) writeFileSync(out, text)
  else if (text !== readFileSync(out, 'utf8')) {
    console.error('scripts/unmount-agents.mjs 不是最新的：跑 npm run gen:unmount 重新生成')
    process.exit(1)
  }
}
