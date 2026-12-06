import { useState } from 'react'
import { t } from '@shared/i18n'
import { ConvWaitSetting } from '@shared/settings-schema'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'
import { Group, NumberField, Row } from './parts'

type Key = keyof ConvWaitSetting
/** 每项的范围：和 shared/settings-schema.ts 的 ConvWaitSetting 一致 */
const RANGE: Record<Key, [number, number]> = {
  inlineSec: [0, 60],
  failGraceMin: [0, 1440],
  timeoutMin: [0, 10080],
  maxPerConv: [1, 5],
}

/**
 * 设置 →「常规」里的「对话等待」一组（ADR 0098，子对话用 message_parent 的 wait 等别的对话）。
 * 自己保存 settings.convWait：填的数合法就存，设置页的自动保存带上最新值（settings-value.ts）
 */
export function ConvWaitGroup() {
  const { settings, setSettings } = useData()
  const cfg = ConvWaitSetting.parse(settings?.convWait ?? {})
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({})
  const valueOf = (k: Key) => draft[k] ?? String(cfg[k])
  const ok = (k: Key, v: string) => /^\d+$/.test(v) && +v >= RANGE[k][0] && +v <= RANGE[k][1]
  const change = async (k: Key, v: string) => {
    setDraft((d) => ({ ...d, [k]: v }))
    if (!settings || !ok(k, v) || +v === cfg[k]) return
    try {
      setSettings(await api.saveSettings({ ...settings, convWait: { ...cfg, [k]: +v } }))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const field = (k: Key, label: string, unit: string, empty?: string) => (
    <NumberField
      value={valueOf(k)}
      onChange={(v) => void change(k, v)}
      unit={unit}
      empty={empty}
      invalid={!ok(k, valueOf(k))}
      error={t('填 {a} 到 {b} 之间的整数', { a: RANGE[k][0], b: RANGE[k][1] })}
      label={label}
    />
  )
  return (
    <Group title={t('对话等待')}>
      <Row
        title={t('默认超时')}
        desc={t('子对话等别的对话时，没写超时就用这个')}
        hint={t(
          '子对话可以登记「等别的对话到某个状态」（完成、合回、说完这一轮……），面板盯着对方的状态，到了叫醒它接着做。超时后也会叫醒它，让它决定接着等还是换做法。留空是一直等，等待条上随时可以点「不等了」。',
        )}
      >
        {field('timeoutMin', t('对话等待默认超时（分钟）'), t('分钟'), t('一直等'))}
      </Row>
      <Row title={t('对方失败多久算等不到')} desc={t('对方失败停着超过这么久还没恢复，就叫醒等的一方')}>
        {field('failGraceMin', t('对方失败多久算等不到（分钟）'), t('分钟'))}
      </Row>
      <Row
        title={t('登记后先等一会')}
        desc={t('很快就能等到的，直接在这一步等到再接着做')}
        hint={t('登记等待后先在工具里等这么多秒：这期间到了就直接把结果交回，省一次叫醒。0 是登记完马上返回。')}
      >
        {field('inlineSec', t('登记后先等（秒）'), t('秒'))}
      </Row>
      <Row title={t('每个对话最多同时等几件')} desc={t('一件可以同时等几个对话')}>
        {field('maxPerConv', t('每个对话最多同时等几件'), t('件'))}
      </Row>
    </Group>
  )
}
