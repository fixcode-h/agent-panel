/**
 * 挂载目录里的清理脚本（scripts/unmount-agents.mjs，ADR 0113）：直接删掉面板文件夹的人也能用它把各 Agent 的配置清干净。
 * 出包时写进 server.mjs（scripts/package.mjs 的 __UNMOUNT_SCRIPT__），从源码运行时读仓库里的那份
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

declare const __UNMOUNT_SCRIPT__: string | undefined
const EMBEDDED = typeof __UNMOUNT_SCRIPT__ === 'string' ? __UNMOUNT_SCRIPT__ : undefined
const SOURCE = path.resolve(import.meta.dirname, '../../..', 'scripts/unmount-agents.mjs')

export const unmountScript = async (): Promise<string> => EMBEDDED ?? (await readFile(SOURCE, 'utf8'))
