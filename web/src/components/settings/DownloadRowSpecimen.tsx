import { t } from '@shared/i18n'
import { DownloadRow } from '@/components/ui/download-row'
import { FileTypeIcon, fileKind, fileKindLabel } from '@/components/ui/file-type-icon'

/** 「设置 · 组件」里的下载行样张：下载中（换过一次来源）、排队、完成、失败四种，最后一条是整屏传输列表用的宽版 */
export function DownloadRowSpecimen() {
  return (
    <div className="flex w-full max-w-xl flex-col">
      <DownloadRow
        name="app-v1.2.0.zip"
        detail="~/Downloads/app-v1.2.0.zip"
        state="running"
        received={18_400_000}
        total={52_000_000}
        speed={6_300_000}
        source={t('gh-proxy 加速（IPv6）')}
        attempts={[{ source: t('原地址'), error: t('{n} 秒没有收到数据', { n: 60 }) }]}
      />
      <DownloadRow
        name="engine-docs.zip"
        state="waiting"
        label={t('等到 {time}', { time: '00:00' })}
        received={0}
        total={1_240_000_000}
      />
      <DownloadRow name="catalog.json" state="done" received={4_200} total={4_200} source="jsDelivr" />
      <DownloadRow
        name="repo-HEAD.zip"
        state="failed"
        received={0}
        error={t(
          '下载失败，试过的来源都不行：{list}。可以换一个来源，或在「设置 · 网络与代理 · GitHub 下载来源」里加镜像前缀。',
          {
            list: 'GitHub：ECONNRESET',
          },
        )}
      />
      <DownloadRow
        wide
        icon={<FileTypeIcon name="demo.mp4" className="h-8 w-8" />}
        name="demo.mp4"
        detail="~/Downloads"
        state="running"
        received={180_000_000}
        total={360_000_000}
        speed={4_100_000}
      />
    </div>
  )
}

/** 各种类型的文件图标：一种一个扩展名 */
const KIND_NAMES = [
  'a.mp4',
  'a.flac',
  'a.png',
  'a.docx',
  'a.xlsx',
  'a.pptx',
  'a.pdf',
  'a.zip',
  'a.exe',
  'a.json',
  'a.bin',
]

/** 「设置 · 组件」里的文件类型图标样张 */
export function FileTypeIconSpecimen() {
  return (
    <div className="flex flex-wrap items-end gap-4">
      {[{ name: 'folder', isDir: true }, ...KIND_NAMES.map((name) => ({ name, isDir: false }))].map((f) => (
        <span key={f.name} className="flex flex-col items-center gap-1 text-caption text-subtle">
          <FileTypeIcon name={f.name} isDir={f.isDir} className="h-8 w-8" />
          {fileKindLabel(fileKind(f.name, f.isDir))}
        </span>
      ))}
    </div>
  )
}
