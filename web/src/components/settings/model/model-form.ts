import type { SetStateAction } from 'react'
import type { ApiConfig } from '@shared/accounts'
import type { GlobalTiers } from '@shared/providers/tiers'
import type { Settings } from '@shared/schema'

/** 「模型」页几块共用的草稿：供应商和三档都交给设置页一起自动保存（use-settings-form.ts） */
export interface ModelForm {
  apis: ApiConfig[]
  setApis: (v: SetStateAction<ApiConfig[]>) => void
  tiers: GlobalTiers
  setTiers: (v: SetStateAction<GlobalTiers>) => void
  /** 存着的设置换上草稿里的供应商和三档：选择器按它算，刚加的供应商不用等保存回来就能选 */
  settings: Settings
}
