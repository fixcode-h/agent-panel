import { t } from '@shared/i18n'
import type { PluginManifest, PluginSource } from '@shared/plugins/types'

/** 插件来源的一行说明：GitHub 仓库、上传的文件、本机目录；没加载起来的插件安装记录可能丢了（没有 source） */
export function sourceLabel(s: PluginSource | undefined, wrap?: PluginManifest['wrap']) {
  // 包装插件：上游仓库固定在哪个提交（ADR 0068）
  if (wrap) return `${wrap.repo}@${wrap.commit.slice(0, 7)}`
  if (!s) return t('安装记录丢了，不知道从哪装的')
  if (s.kind === 'github') return `GitHub · ${s.ref}${s.tag && s.tag !== 'HEAD' ? ` @ ${s.tag}` : ''}`
  if (s.kind === 'zip') return t('压缩包 · {name}', { name: s.ref })
  return t('本机目录 · {dir}', { dir: s.ref })
}
