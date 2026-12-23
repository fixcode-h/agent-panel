/**
 * 这份代码认得到第几版数据：迁移文件名开头的四位数取最大。
 * 出包时写进包的 package.json（dataVersion），换成别的版本之前面板靠它判断读不读得全现在的数据（server/update/data-choice.ts）。
 * 从文件名取、不 import 迁移：出包脚本是普通 node 脚本，跑不了 TypeScript
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'

export function dataVersion(root) {
  const versions = readdirSync(path.join(root, 'server', 'migrations'))
    .map((f) => /^(\d{4})-.+\.ts$/.exec(f)?.[1])
    .filter(Boolean)
  if (!versions.length) throw new Error('server/migrations 里没有迁移文件，认不出数据版本')
  return Math.max(...versions.map(Number))
}
