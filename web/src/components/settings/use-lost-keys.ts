import { api } from '@/lib/api'
import { useResource } from '@/lib/api/use-resource'

const NONE: string[] = []

/** 密钥解不开、要重新填的供应商 id：供应商卡片标红用。重新填好存下之后，跟着「设置变了」的通知重取 */
export const useLostKeys = (): string[] => useResource(api.lostKeys, { changed: 'settings' }).data ?? NONE
