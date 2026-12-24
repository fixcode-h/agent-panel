/** CLI 定义里的路径写法怎么展开。只用 Node 自带模块：不依赖面板的清理脚本（server/mounts/unmount-cli.ts）也用它 */
import { homedir } from 'node:os'
import path from 'node:path'

/** ~ 是用户目录，${ENV:-默认值} 先取环境变量 */
export function expandPath(dir: string): string {
  const d = dir.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, k: string, def = '') => process.env[k] || def)
  return d === '~' || d.startsWith('~/') ? path.join(homedir(), d.slice(1)) : path.resolve(d)
}
