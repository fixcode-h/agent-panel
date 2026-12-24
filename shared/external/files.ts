/**
 * 对外入口落在 <数据目录>/mount/ 下的几个 JSON（ADR 0114）：面板写，转接程序、钩子程序读（tools/ 是转接程序自己写的缓存）。
 * 都不进备份；写一律先写临时文件再改名，转接程序随时在读。
 *
 * 用户开着的会话里跑的是几天前的转接程序（Codex 的后台进程会一直留着），所以同一个 v 里只加字段，不改不删；
 * 非改不可时把 FILE_VERSION 加一，旧程序读到会请用户开新会话，不去猜字段。
 * 这里不引 zod：转接程序打成单文件，字段手工判断，坏了当没有
 */
import type { HooksSpec } from '../hooks/index.ts'

export const FILE_VERSION = 1

/** 文件名，都在挂载目录下 */
export const MOUNT_FILES = {
  bridge: 'bridge.mjs',
  hook: 'hook.mjs',
  /** 钩子程序出错时自己写的几行，只留最近的 */
  hookLog: 'hook.log',
  entry: 'entry.json',
  projects: 'projects.json',
  keys: 'keys',
  tools: 'tools',
  /** tools/<cli>/ 里没认出项目时的那一份；认出来的按项目根的 sha1 前 12 位命名 */
  toolsBase: 'base.json',
  files: 'files',
} as const

/** entry.json：面板监听成功后写；正常退出时删掉（先核对 pid 是自己，别删了新面板写的），重启前写 restarting */
export interface EntryFile {
  v: number
  port: number
  pid: number
  version: string
  startedAt: string
  /** 什么时候开始重启的（更新、改设置）：转接程序等它回来，RESTART_MS 内有效 */
  restarting?: string
  /** 勾选、插件、项目变了就加一：转接程序看到变了重新拉清单 */
  rev: number
}

/** 会话号、项目目录从哪取，来自 CLI 定义的 mount.outside（shared/mounts/pointer-schema.ts） */
export interface OutsideFacts {
  /** 会话号在哪个环境变量里 */
  sessionEnv?: string
  /** 会话号在每次调用的 params._meta 的哪个键路径上 */
  sessionMeta?: string[]
  /** 项目目录在哪个环境变量里；没有就用进程的当前目录 */
  cwdEnv?: string
}

/**
 * 钩子程序要的那几项，来自 CLI 定义的 hooks（shared/hooks/index.ts）：丢掉哪些字段、怎么认工具、
 * 工具前拒绝和补说明写成什么样（面板没开时它自己回答）
 */
export type HookFormat = Pick<HooksSpec, 'dropInput' | 'skipWhen' | 'toolNames' | 'toolFields' | 'editCommands'> & {
  deny?: unknown
  context?: unknown
}

/** keys/<cli>.json，权限 0600：一个 Agent 一份，挂载时生成，卸下就删 */
export interface KeyFile {
  v: number
  id: string
  /** 32 字节随机，base64url */
  key: string
  cli: string
  cliName: string
  outside: OutsideFacts
  /** 勾着的自动保护：面板没开时钩子程序看它决定做不做 P4 签出 */
  guards: string[]
  hooks?: HookFormat
  createdAt: string
}

/** tools/<cli>/ 下的一份：上次的工具清单，面板没开时转接程序拿它回 */
export interface ToolCache {
  v: number
  /** 项目根（/ 分隔）；base.json 为空 */
  root: string
  version: string
  at: string
  instructions: string
  /** tools/list 的原样条目 */
  tools: unknown[]
}

/** projects.json：面板里的项目，启动和项目增删改时写；钩子程序在面板没开时用 */
export interface ProjectsFile {
  v: number
  projects: { id: string; name: string; root: string; p4: boolean }[]
}

/** 不在、坏了是 undefined；'newer' 是比自己新的面板写的，请用户开新会话 */
export type FileRead<T> = T | 'newer' | undefined

type Fields = Record<string, unknown>

/** text 是文件内容，读不到时给 undefined */
function parse<T>(text: string | undefined, read: (x: Fields) => T | undefined): FileRead<T> {
  let x: Fields
  try {
    x = JSON.parse(text ?? '') as Fields
  } catch {
    return undefined // 正在换文件或被改坏了：和没有一样处理
  }
  if (!x || typeof x !== 'object' || typeof x.v !== 'number') return undefined
  return x.v > FILE_VERSION ? 'newer' : read(x)
}

const str = (x: unknown) => (typeof x === 'string' ? x : '')
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
const isInt = (x: unknown): x is number => Number.isInteger(x)

export const parseEntry = (text: string | undefined): FileRead<EntryFile> =>
  parse(text, (x) =>
    isInt(x.port) && isInt(x.pid)
      ? {
          v: FILE_VERSION,
          port: x.port,
          pid: x.pid,
          version: str(x.version),
          startedAt: str(x.startedAt),
          ...(str(x.restarting) && { restarting: str(x.restarting) }),
          rev: isInt(x.rev) ? x.rev : 0,
        }
      : undefined,
  )

export const parseKey = (text: string | undefined): FileRead<KeyFile> =>
  parse(text, (x) => {
    if (!str(x.id) || !str(x.key) || !str(x.cli)) return undefined
    const o = (x.outside && typeof x.outside === 'object' ? x.outside : {}) as Fields
    const sessionMeta = strings(o.sessionMeta)
    return {
      v: FILE_VERSION,
      id: str(x.id),
      key: str(x.key),
      cli: str(x.cli),
      cliName: str(x.cliName) || str(x.cli),
      outside: {
        ...(str(o.sessionEnv) && { sessionEnv: str(o.sessionEnv) }),
        ...(sessionMeta.length && { sessionMeta }),
        ...(str(o.cwdEnv) && { cwdEnv: str(o.cwdEnv) }),
      },
      guards: strings(x.guards),
      ...(x.hooks && typeof x.hooks === 'object' ? { hooks: x.hooks as HookFormat } : {}),
      createdAt: str(x.createdAt),
    }
  })

export const parseToolCache = (text: string | undefined): FileRead<ToolCache> =>
  parse(text, (x) =>
    Array.isArray(x.tools)
      ? {
          v: FILE_VERSION,
          root: str(x.root),
          version: str(x.version),
          at: str(x.at),
          instructions: str(x.instructions),
          tools: x.tools,
        }
      : undefined,
  )

export const parseProjects = (text: string | undefined): FileRead<ProjectsFile> =>
  parse(text, (x) =>
    Array.isArray(x.projects)
      ? {
          v: FILE_VERSION,
          projects: (x.projects as Fields[])
            .filter((p) => p && str(p.id) && str(p.root))
            .map((p) => ({ id: str(p.id), name: str(p.name), root: str(p.root), p4: p.p4 === true })),
        }
      : undefined,
  )

/** 重启多久还没回来就当没开：再久多半是没起来 */
export const RESTART_MS = 180_000

/** 面板正在重启、还值得等 */
export function isRestarting(e: Pick<EntryFile, 'restarting'>, now = Date.now()): boolean {
  const ago = now - Date.parse(e.restarting ?? '')
  return ago < RESTART_MS // 没写、写坏了是 NaN，比较结果是 false
}
