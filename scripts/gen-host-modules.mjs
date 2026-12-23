#!/usr/bin/env node
/**
 * 开放给插件的面板模块：清单只在 shared/plugins/host-modules.json 写一次，网页和服务端的两张「路径 → 模块」表由这里生成
 * （重构设计 2026-12-18 第四期）。以前加一个模块要改三处（清单 + 两张表），靠单测对账；现在只改清单再跑：
 *   node scripts/gen-host-modules.mjs          重写两张表，从清单里删掉的模块顺带记进 host-modules-removed.json
 *   node scripts/gen-host-modules.mjs --check  只核对（npm run lint 会跑），对不上就失败
 * 准备去掉的模块先写进 host-modules-deprecated.json（用到的插件卡片上会提醒），至少隔一个次版本再从清单里删；
 * 删的时候从那边一起去掉，--check 会核对。
 * 两张表必须是静态 import：打包工具要靠它知道哪些模块进包。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const list = JSON.parse(readFileSync('shared/plugins/host-modules.json', 'utf8'))
const WEB_TABLE = 'web/src/plugins/host-modules.ts'
const SERVER_TABLE = 'server/plugins/host-modules.ts'
const REMOVED = 'shared/plugins/host-modules-removed.json'
const DEPRECATED = 'shared/plugins/host-modules-deprecated.json'
const HEAD = '// 生成物，不要手改：改 shared/plugins/host-modules.json 后跑 node scripts/gen-host-modules.mjs\n'

/** 路径变成变量名：server/exec/find-command → serverExecFindCommand */
const ident = (key) =>
  key
    .replace(/^@/, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w))
    .join('')

function web() {
  const from = (k) => (k.startsWith('shared/') ? `@${k}` : k.startsWith('web/src/') ? `@/${k.slice(8)}` : k)
  const rows = [...list.web, ...list.webPackages].map((k) => `  '${k}': () => import('${from(k)}'),`)
  return `${HEAD}/**
 * 插件网页部分能直接 import 的面板模块（插件接口 4，ADR 0059）。键是面板源码里的路径（不带扩展名），
 * 清单在 shared/plugins/host-modules.json（插件仓库 sdk/ 里有副本，插件构建时按它把这些 import 接到 globalThis.__agentPanel.modules）。
 * 插件拿到的是面板正在用的同一份模块：数据、导航、提示、对话组件的状态和面板一致，不是另打包的一份。
 * 大块的界面（UI 设计这类整页插件）靠它复用面板的对话、输入框和基础组件，不用把面板源码抄一份。
 * 用 import() 按需加载：只有开着的插件有网页入口时才拉这些块，不加进首屏。
 * 包也在清单里（webPackages）：插件画自己的流程图要和面板的 GraphCanvas 共用同一份 xyflow，两份实例的上下文对不上。
 */
export const WEB_HOST_MODULES: Record<string, () => Promise<object>> = {
${rows.join('\n')}
}

let loaded: Promise<Record<string, object>> | undefined
/** 加载全部开放模块（只加载一次），插件的网页入口 import 之前调 */
export const loadHostModules = () =>
  (loaded ??= Promise.all(Object.entries(WEB_HOST_MODULES).map(async ([k, load]) => [k, await load()] as const)).then(
    (xs) => Object.fromEntries(xs),
  ))
`
}

function server() {
  // 这张表在 server/plugins/ 下：同目录的用 ./，其余按相对路径
  const from = (k) =>
    k.startsWith('server/plugins/')
      ? `./${k.slice(15)}.ts`
      : k.startsWith('server/')
        ? `../${k.slice(7)}.ts`
        : `../../${k}.ts`
  const mods = list.server
  const imports = [
    ...mods.map((k) => `import * as ${ident(k)} from '${from(k)}'`),
    ...list.serverPackages.map((k) => `import * as ${ident(k)} from '${k}'`),
  ]
  const rows = [
    ...mods.map((k) => `  '${k}': ${ident(k)},`),
    ...list.serverPackages.map((k) => (ident(k) === k ? `  ${k},` : `  '${k}': ${ident(k)},`)),
  ]
  return `${HEAD}${imports.join('\n')}

/**
 * 插件服务端能直接 import 的面板模块（插件接口 4，ADR 0059）。键是面板源码里的路径（不带扩展名），
 * 清单在 shared/plugins/host-modules.json（插件仓库 sdk/ 里有副本，插件构建时按它把这些 import 接到
 * globalThis.__agentPanelServer.modules）。插件拿到的是面板进程里正在用的同一份：跑 CLI、提问、设置、出图的状态都和面板一致。
 * 整块搬出去的功能（UI 设计）靠它用面板跑 CLI、出图和提问的能力，不用另起一套。
 */
export const SERVER_HOST_MODULES: Record<string, object> = {
${rows.join('\n')}
}

/** 插件的服务端入口 import 之前调：把开放的模块挂到全局 */
export function exposeHostModules() {
  ;(globalThis as { __agentPanelServer?: unknown }).__agentPanelServer ??= { modules: SERVER_HOST_MODULES }
}
`
}

const format = (file, text) =>
  execFileSync('npx', ['prettier', '--config', 'config/.prettierrc.json', '--stdin-filepath', file], {
    input: text,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })

/** 现有的表里有哪些模块：'路径': 或者 zod: / zod, 这样的一行一个 */
const keysIn = (file) =>
  [
    ...readFileSync(file, 'utf8')
      .split(/_HOST_MODULES: Record<.*= \{\r?\n/)[1]
      .split(/\r?\n\}/)[0]
      .matchAll(/^ {2}(?:'([^']+)'|(\w+))[:,]/gm),
  ].map((m) => m[1] ?? m[2])

/**
 * 从清单里删掉的模块记进 host-modules-removed.json：还在用它的旧插件会被拒载，面板靠这份记录说「插件太旧，升级插件」
 * 而不是「先升级面板」（shared/plugins/host-modules-check.ts）。重新生成时拿旧表和新清单比，漏不了；重新开放的从里面去掉。
 */
function removed() {
  const old = JSON.parse(readFileSync(REMOVED, 'utf8'))
  const side = (k, table) => {
    const open = new Set([...list[k], ...list[`${k}Packages`]])
    const gone = keysIn(table).filter((x) => !open.has(x))
    return [...new Set([...old[k], ...gone])].filter((x) => !open.has(x)).sort()
  }
  return JSON.stringify({ web: side('web', WEB_TABLE), server: side('server', SERVER_TABLE) })
}

const out = [
  // 要拿现有的表比出删了哪些，排在重写表之前
  [REMOVED, removed()],
  [WEB_TABLE, web()],
  [SERVER_TABLE, server()],
].map(([file, text]) => [file, format(file, text)])

// 标了「准备去掉」的必须还开放着：删了模块忘了从这边去掉，或者写错路径，提醒就永远对不上
const stray = Object.values(JSON.parse(readFileSync(DEPRECATED, 'utf8'))).flatMap((d) =>
  ['web', 'server'].flatMap((k) => (d[k] ?? []).filter((x) => !list[k].includes(x))),
)
if (stray.length) {
  console.error(`${DEPRECATED} 里这些模块已经不在开放清单里：${[...new Set(stray)].join('、')}。从那边一起去掉`)
  process.exit(1)
}

if (process.argv.includes('--check')) {
  const stale = out.filter(([file, text]) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text).map(([f]) => f)
  if (stale.length) {
    console.error(
      `开放模块的表和清单对不上：${stale.join('、')}。跑 node scripts/gen-host-modules.mjs 重新生成（不要手改这两个文件）`,
    )
    process.exit(1)
  }
  console.log('开放模块检查通过')
} else {
  for (const [file, text] of out) writeFileSync(file, text)
  console.log(`已按清单重新生成 ${out.map(([f]) => f).join('、')}`)
}
