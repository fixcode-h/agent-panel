import type { MountKind } from '@shared/mounts/items'
import type { PermLevel } from '@shared/mounts/meta'
import type { MountAgentRow, MountProblem, MountProblemCode, MountWriteView } from '@shared/mounts/schema'
import { t } from '@shared/i18n'
import { worstProblem, type CellBlocked } from '@/lib/mounts/view'
import type { StatusTone } from '@/components/ui/status-pill'

/** 「挂载到 Agent」页上各种状态、原因的说法，几处共用一份 */

/** 条目行首的类型标 */
export const KIND: Record<MountKind, { label: () => string; tone: 'neutral' | 'accent' | 'warning' }> = {
  rules: { label: () => t('约定'), tone: 'neutral' },
  skill: { label: () => t('技能'), tone: 'neutral' },
  tool: { label: () => t('工具'), tone: 'accent' },
  mcp: { label: () => 'MCP', tone: 'accent' },
  hook: { label: () => t('钩子'), tone: 'warning' },
}

/** 「外面能做什么」的三档 */
export const PERM_LEVEL: Record<PermLevel, () => string> = {
  allow: () => t('直接做'),
  ask: () => t('先问我'),
  deny: () => t('不许'),
}

const BROKEN: Record<MountProblemCode, { tone: StatusTone; label: () => string }> = {
  unreadable: { tone: 'err', label: () => t('配置读不通') },
  overridden: { tone: 'err', label: () => t('没生效') },
  target: { tone: 'err', label: () => t('没生效') },
  missing: { tone: 'wait', label: () => t('少了一处') },
  changed: { tone: 'wait', label: () => t('被改过') },
  extra: { tone: 'wait', label: () => t('对不上账') },
  untrusted: { tone: 'wait', label: () => t('等你信任') },
}

/** 状态胶囊：挂着但有问题时写最要紧的那个，不能还显示「已挂载」 */
export function statusLook(row: Pick<MountAgentRow, 'status' | 'problems'>): { tone: StatusTone; label: string } {
  if (row.status === 'unmounted') return { tone: 'idle', label: t('没挂载') }
  if (row.status === 'mounted') return { tone: 'ok', label: t('已挂载') }
  if (row.status === 'legacy') return { tone: 'wait', label: t('旧挂法') }
  const code = worstProblem(row.problems)
  return code ? { tone: BROKEN[code].tone, label: BROKEN[code].label() } : { tone: 'wait', label: t('要检查') }
}

/** 一个问题：出了什么事、怎么办 */
export function problemText(p: MountProblem, name: string): string {
  const { file } = p
  switch (p.code) {
    case 'overridden':
      return t(
        '{name} 现在只读 {file}，读不到面板写的约定。把那个文件里的内容挪进它平时的全局说明、再删掉那个文件，新开的会话就能读到。',
        { name, file },
      )
    case 'changed':
      return t('{file} 里由面板写的那一处被改过。点「重新写」换成面板的，或者点「卸下」；动它之前会先问你。', { file })
    case 'missing':
      return t('{file} 里由面板写的那一处不见了，多半是被删掉或者被别的程序覆盖了。点「重新写」补上。', { file })
    case 'target':
      return t('{file} 指过去的目录或文件不在了。点「重新写」会重新生成一份。', { file })
    case 'unreadable':
      return t('{file} 的格式有错、读不通，面板不敢往里写。先把这个文件修好，再点「重新写」。', { file })
    case 'extra':
      return t(
        '{file} 里有面板写过的内容，但这个面板没有记过账：可能是另一个面板写的，也可能是记录丢了。点「重新写」归到这个面板名下，或者点「卸下」清掉。',
        { file },
      )
    case 'untrusted':
      return t(
        '{name} 还没信任这几个自动保护，信任之前它们不会跑：开一个 {name} 会话，弹出 Hooks need review 时选 Trust all and continue。',
        { name },
      )
  }
}

/** 条目勾不了的原因；agent 是哪个 Agent 上勾不了，needs 是它要用的工具组的名字 */
export function blockedText(code: CellBlocked, a: { agent?: string; needs?: string } = {}): string {
  const agent = a.agent ?? ''
  switch (code) {
    case 'later':
      return t('这一组还没对外开放，后面的版本放开了就能勾')
    case 'plugin-old':
      return t('插件没跑起来或版本太旧，开着并升级到最新版后就能勾')
    case 'needs-tools':
      return t('正文里要用面板的工具，离开面板用不了')
    case 'needs-group':
      return a.needs ? t('离不开「{needs}」，它现在用不了', { needs: a.needs }) : t('离不开的那组工具现在用不了')
    case 'taken':
      return t('{agent} 自己的配置里已经有同名的，不重复挂；想换成面板带的，先把它自己那份删掉', { agent })
    case 'installed':
      return t('{agent} 的技能目录里已经有一份同名的，是你自己放的或者改过，这个就不挂了；要用面板的，先把那份挪走', {
        agent,
      })
    case 'inline-hooks':
      return t(
        '{agent} 的配置里，你自己的钩子写在一行里（hooks = {…}），面板的接不上去：先改成 [[hooks.事件名]] 的写法',
        {
          agent,
        },
      )
  }
}

/** 往配置里写的一处叫什么 */
export const WRITE_KIND: Record<MountWriteView['kind'], () => string> = {
  doc: () => t('全局说明里加一段'),
  'json-key': () => t('设置里加一项'),
  'json-item': () => t('设置的列表里加一条'),
  'toml-table': () => t('配置里加一节'),
  'toml-items': () => t('配置里加一个钩子'),
  link: () => t('放一个链接，指到'),
}
