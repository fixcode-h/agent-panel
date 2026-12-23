import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { PluginRejected, type BrokenPlugin } from '../../shared/plugins/broken.ts'
import { PluginManifest, type PluginManifest as Manifest, type PluginSource } from '../../shared/plugins/types.ts'

/**
 * 没加载起来的插件：除了报错，再尽量从清单里读出名字、版本，说清该升级谁（shared/plugins/broken.ts 的 fix）。
 * manifest 只在服务端用：删除时照正常插件清掉它带进来的角色和工作流副本
 */
export interface BrokenEntry extends BrokenPlugin {
  manifest?: Manifest
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 读包时抛的错换成给用户看的一句：找不到文件、JSON 坏了时原文是英文，也看不出该怎么办 */
function reason(err: unknown, dir: string, source?: PluginSource) {
  const e = err as NodeJS.ErrnoException
  if (e.code === 'ENOENT')
    return source?.kind === 'dir'
      ? t('链接的本机目录 {dir} 里没有 plugin.json：目录可能挪走了，或者还没构建', { dir })
      : t('插件包不完整：里面没有 plugin.json')
  if (err instanceof SyntaxError) return t('插件包里的 JSON 文件读不出来：{error}', { error: e.message })
  return e.message
}

export async function describeBroken(
  id: string,
  err: unknown,
  dir: string,
  source?: PluginSource,
): Promise<BrokenEntry> {
  let raw: Record<string, unknown> = {}
  try {
    // 清单读不出来、或者写的 id 和目录对不上（那是别的插件的清单，名字、角色都不能算到这个头上）：名字用 id，版本为空
    const got = dir && (JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8')) as Record<string, unknown>)
    if (got && got.id === id) raw = got
  } catch {
    // 同上
  }
  const m = PluginManifest.safeParse(raw).data
  return {
    ...entry(id, raw, reason(err, dir, source), source),
    fix: err instanceof PluginRejected ? err.fix : 'package',
    ...(m && { manifest: m as unknown as Manifest }),
  }
}

/** 包读得出来、只是依赖没满足的（插件接口 10） */
export const brokenByRequires = (m: Manifest, error: string, source?: PluginSource): BrokenEntry => ({
  ...entry(m.id, m as unknown as Record<string, unknown>, error, source),
  fix: 'requires',
  manifest: m,
})

function entry(id: string, raw: Record<string, unknown>, error: string, source?: PluginSource) {
  const wrap = str((raw.wrap as { repo?: unknown } | undefined)?.repo)
  return {
    id,
    name: str(raw.name) || id,
    version: str(raw.version),
    icon: str(raw.icon) || 'puzzle',
    error,
    ...(source && { source }),
    ...(wrap && { wrap }),
  }
}

/** 交给网页的部分：清单不带过去（可能很大，卡片用不上） */
export const publicBroken = ({ manifest: _m, ...b }: BrokenEntry): BrokenPlugin => b
