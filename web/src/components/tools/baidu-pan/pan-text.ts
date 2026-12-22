import { hhmm, ymd } from '@shared/datetime'
import { t } from '@shared/i18n'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import type { PanSortKey } from '@shared/tools/baidu-pan/view'

export const dayTime = (ms: number) => `${ymd(new Date(ms))} ${hhmm(new Date(ms))}`
export const fileTime = (f: PanFile) => (f.mtime ? dayTime(f.mtime) : '')
export const sortLabel = (k: PanSortKey) => ({ name: t('文件名'), size: t('大小'), mtime: t('修改时间') })[k]
