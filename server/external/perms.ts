/** 「外面能做什么」（ADR 0114）：每一行现在是哪一档，存在 config/external-perms.json，只存用户改过的 */
import { z } from 'zod'
import { strictest, type PermRow } from '../../shared/external/perms.ts'
import { t } from '../../shared/i18n.ts'
import { toolItemId } from '../../shared/mounts/items.ts'
import { PermLevel, type MountPerm } from '../../shared/mounts/meta.ts'
import { PANEL_ID, PANEL_PERMS } from '../../shared/mounts/panel-groups.ts'
import { activePlugins, installedPlugins } from '../../shared/plugins/index.ts'
import { log } from '../log.ts'
import { dataPath, onReset } from '../store.ts'
import { toolConfig } from '../tools/config-file.ts'
import { externalChanged } from './entry-file.ts'

const PermFile = z.object({ v: z.literal(1), levels: z.record(z.string(), PermLevel) })
type PermFile = z.infer<typeof PermFile>

const file = toolConfig<PermFile>({
  file: dataPath('config/external-perms.json'),
  schema: PermFile,
  initial: () => ({ v: 1, levels: {} }),
  scope: 'external',
})

/** 用户改过的那几行。undefined：还没读到，或者文件坏了——不知道他改过什么，不能当成没改过 */
let chosen: Record<string, PermLevel> | undefined // 模块状态：配置副本，启动时读、改了写回，换数据时重读
let reading: Promise<void> | undefined // 模块状态：排队，同一时刻只读一次

async function read() {
  try {
    const { levels } = await file.load()
    chosen = file.notice() ? undefined : levels
  } catch (e) {
    chosen = undefined
    log.warn('external', '「外面能做什么」读不出来，先全部按先问', { error: (e as Error).message })
  }
}

/** 要用 levelOf 之前先等它一次；读不出来的下次再读 */
export const permsReady = (): Promise<void> =>
  chosen ? Promise.resolve() : (reading ??= read().finally(() => (reading = undefined)))

// 换了整份数据（导入备份、还原）：下一次用到时重新读
onReset(() => {
  chosen = undefined
})

interface Owner {
  id: string
  name: string
  perms: readonly MountPerm[]
}

const panel = (): Owner => ({ id: PANEL_ID, name: t('Agent 面板'), perms: PANEL_PERMS })
const plugins = (list: ReturnType<typeof activePlugins>): Owner[] =>
  list.map((m) => ({ id: m.id, name: t(m.name), perms: m.mount?.perms ?? [] }))

function definitionOf(fullId: string): MountPerm | undefined {
  const at = fullId.indexOf('.')
  const owner = fullId.slice(0, at)
  const o = [panel(), ...plugins(installedPlugins())].find((x) => x.id === owner)
  return o?.perms.find((p) => p.id === fullId.slice(at + 1))
}

/**
 * 内存里一份，写的时候更新；不认识的行按先问。文件坏了读不出来时不当成「没改过」：
 * 默认直接做的改成先问，默认就不许的仍然不许
 */
export function levelOf(fullId: string): PermLevel {
  const def = definitionOf(fullId)
  if (!def) return 'ask'
  if (!chosen) return strictest([def.default, 'ask'])
  return (Object.hasOwn(chosen, fullId) ? chosen[fullId] : undefined) ?? def.default
}

/** 给人看的行名；清单里没有的行（插件写错了、插件关了）显示编号 */
export const permLabel = (fullId: string) => {
  const def = definitionOf(fullId)
  return def ? t(def.label) : fullId
}

/** 面板自己的和开着的插件的全部行 */
export async function permRows(): Promise<PermRow[]> {
  await permsReady()
  return [panel(), ...plugins(activePlugins())].flatMap((o) =>
    o.perms.map((p) => ({
      id: `${o.id}.${p.id}`,
      label: t(p.label),
      desc: p.desc ? t(p.desc) : '',
      from: o.name,
      level: levelOf(`${o.id}.${p.id}`),
      default: p.default,
      items: p.groups.map((g) => toolItemId(o.id, g)),
    })),
  )
}

/** null 恢复默认 */
export async function setLevel(fullId: string, level: PermLevel | null): Promise<void> {
  if (!definitionOf(fullId)) throw new Error(t('没有这一行：{id}', { id: fullId }))
  await permsReady()
  // 文件坏过：页面上看到的是「全部先问」，这次一起存下来，不能存了一行，别的就悄悄变回「直接做」
  const shown = chosen ? undefined : Object.fromEntries((await permRows()).map((r) => [r.id, r.level]))
  const next = await file.update((now) => {
    const { [fullId]: _old, ...rest } = shown ?? now.levels
    return { v: 1, levels: level ? { ...rest, [fullId]: level } : rest }
  })
  chosen = next.levels
  // 设成「不许」的工具不再列，放开的要列出来
  externalChanged()
}
