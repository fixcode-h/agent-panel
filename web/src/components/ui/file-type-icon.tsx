import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'

export type FileKind =
  'folder' | 'video' | 'audio' | 'image' | 'doc' | 'sheet' | 'slide' | 'pdf' | 'archive' | 'app' | 'code' | 'other'

const EXT: [FileKind, RegExp][] = [
  ['video', /^(mp4|mkv|avi|mov|wmv|flv|webm|m4v|rmvb|rm|ts|m2ts|mpe?g|3gp|vob)$/],
  ['audio', /^(mp3|flac|wav|aac|m4a|ogg|ape|wma|opus|aiff?|mid|dsf)$/],
  ['image', /^(png|jpe?g|gif|webp|svg|bmp|ico|tiff?|heic|raw|psd|psb|ai|tga|exr|hdr)$/],
  ['pdf', /^pdf$/],
  ['sheet', /^(xlsx?|xlsm|csv|tsv|et|numbers)$/],
  ['slide', /^(pptx?|ppsx?|dps|key)$/],
  ['doc', /^(docx?|wps|rtf|txt|md|mdx|epub|mobi|azw3?|pages|srt|ass|nfo|log)$/],
  ['archive', /^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|cab|iso|img|dmg|z\d\d|r\d\d|\d{3})$/],
  ['app', /^(exe|msi|apk|ipa|appx|msix|deb|rpm|pkg|appimage|jar|xapk|bat|cmd)$/],
  [
    'code',
    /^(tsx|jsx?|mjs|cjs|vue|py|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|lua|sh|ps1|jsonc?|ya?ml|toml|ini|xml|html?|css|sql|uproject|uplugin)$/,
  ],
]

/** 按扩展名分类。.ts 当视频：这个图标用在网盘、下载这类列表，看代码的文件树用 lib/file-icon.ts */
export function fileKind(name: string, isDir = false): FileKind {
  if (isDir) return 'folder'
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return EXT.find(([, re]) => re.test(ext))?.[0] ?? 'other'
}

/** 「类型」一栏里的字 */
export const fileKindLabel = (kind: FileKind) =>
  ({
    folder: t('文件夹'),
    video: t('视频'),
    audio: t('音频'),
    image: t('图片'),
    doc: t('文档'),
    sheet: t('表格'),
    slide: t('演示文稿'),
    pdf: 'PDF',
    archive: t('压缩包'),
    app: t('安装包'),
    code: t('代码'),
    other: t('其他'),
  })[kind]

/** 白色图案：都画在页面下半部 8–24 × 13–25 这一块里，和折角错开 */
const GLYPH: Record<Exclude<FileKind, 'folder'>, ReactNode> = {
  video: <path d="M13 14.6v8.8a.8.8 0 0 0 1.2.7l7-4.4a.8.8 0 0 0 0-1.4l-7-4.4a.8.8 0 0 0-1.2.7Z" fill="currentColor" />,
  audio: (
    <>
      <path d="M14 22.5v-8.2l6.5-1.5v8" />
      <circle cx="12.3" cy="22.6" r="1.8" fill="currentColor" />
      <circle cx="18.8" cy="21" r="1.8" fill="currentColor" />
    </>
  ),
  image: (
    <>
      <path d="m8.5 24 4.2-5.6 3 3.6 2.2-2.6 5.6 4.6Z" fill="currentColor" />
      <circle cx="19.6" cy="15.6" r="1.7" fill="currentColor" stroke="none" />
    </>
  ),
  doc: <path d="M10.5 15.5h11M10.5 19.2h11M10.5 22.9h6.5" />,
  sheet: <path d="M10.3 14.8h11.4v8.8H10.3ZM10.3 19.2h11.4M16 14.8v8.8" />,
  slide: <path d="M10 14.6h12v7H10ZM16 21.6v2.6M13.2 24.4h5.6" />,
  pdf: (
    <path d="M9.8 23.6c3.2-1.2 6.4-6 6-8.6-.2-1.3-1.9-1.2-1.8.3.2 2.7 4.2 6.6 7.4 6.6 1.6 0 1.4-1.8-.2-1.9-3.4-.2-7.6 1.2-9.8 3.2-1 .9-2.4.8-1.6.4Z" />
  ),
  archive: (
    <>
      <path d="M15 4.5h2M15 7.5h2M15 10.5h2M15 13.5h2" />
      <rect x="13.6" y="16.4" width="4.8" height="6.6" rx="1.4" />
    </>
  ),
  app: <path d="M16 13.6v6.6M13 17.6l3 3 3-3M10.4 23.6h11.2" />,
  code: <path d="m13 15.6-3.4 3.6 3.4 3.6M19 15.6l3.4 3.6-3.4 3.6" />,
  other: <path d="M13.4 16.4a2.6 2.6 0 1 1 3.9 2.3c-.8.5-1.3 1-1.3 1.9M16 23.4v.1" />,
}

/**
 * 按类型着色的文件图标：文件夹是实心夹子，文件是带折角的彩色页面加白色图案，扫一眼就能分出视频、压缩包、文档。
 * 网盘、下载记录这类以文件为主的列表用它；颜色在 index.css 的 --ft-*，样子在「设置 · 组件」里看得到。
 * 代码文件树仍用单色的 lib/file-icon.ts
 */
export function FileTypeIcon({
  name,
  isDir,
  className,
}: {
  name: string
  isDir?: boolean
  /** 尺寸，默认 24px */
  className?: string
}) {
  const kind = fileKind(name, isDir)
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden
      data-file-kind={kind}
      className={cn('h-6 w-6 shrink-0', className)}
      style={{ color: `var(--ft-${kind})` }}
    >
      {kind === 'folder' ? (
        <>
          <path
            d="M3 9a3 3 0 0 1 3-3h6.1a3 3 0 0 1 2.2 1L16 8.8h10a3 3 0 0 1 3 3V20H3Z"
            fill="color-mix(in oklab, currentColor 72%, black)"
          />
          <rect x="3" y="11.4" width="26" height="15.6" rx="3" fill="currentColor" />
          <rect x="6.5" y="22.4" width="7" height="1.6" rx=".8" fill="#fff" opacity=".55" />
        </>
      ) : (
        <>
          <path d="M8 2.5h11.2L27 10.3V26.5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-21a3 3 0 0 1 3-3Z" fill="currentColor" />
          <path d="M19.2 2.5 27 10.3h-4.8a3 3 0 0 1-3-3Z" fill="#fff" opacity=".45" />
          <g
            style={{ color: '#fff' }}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {GLYPH[kind]}
          </g>
        </>
      )}
    </svg>
  )
}
