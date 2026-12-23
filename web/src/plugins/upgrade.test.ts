/** 插件能不能升、没加载起来的卡片怎么说：升级按钮、「N 个有新版本」、一键更新、「可安装」列不列都按这里算 */
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { BrokenFix, BrokenPlugin } from '@shared/plugins/broken'
import { setLang } from '@shared/i18n'
import type { MarketResult } from '@/plugins/api'
import { pluginApi } from '@/plugins/api'
import type { PluginRow } from '@/plugins/registry'
import { checkUpdates, pluginUpdatesState, pruneUpdates } from '@/plugins/updates'
import {
  brokenAdvice,
  brokenUpgradeFor,
  listedAsAvailable,
  marketSwapFor,
  upgradableRow,
  upgradeFor,
} from '@/plugins/upgrade'

setLang('zh')
const entry = (id: string, version: string) => ({ id, name: id, version, description: '', icon: 'puzzle' })
const market = (...plugins: MarketResult['plugins'] & object): MarketResult => ({
  repo: 'o/market',
  defaultRepo: 'o/market',
  plugins,
  fetchedAt: 'now',
})
const broken = (more: Partial<BrokenPlugin> = {}): BrokenPlugin => ({
  id: 'demo',
  name: '示例',
  version: '1.0.0',
  icon: 'puzzle',
  error: '太旧',
  fix: 'plugin',
  source: { kind: 'github', ref: 'o/market' },
  ...more,
})
const row = (id: string, version: string) =>
  ({ manifest: { id, version }, source: { kind: 'github', ref: 'o/market' } }) as unknown as PluginRow
const none = new Map()

test('没加载起来的插件：市场列表里有新版就能升，不用等检查更新；没有新版不给按钮', () => {
  assert.deepEqual(brokenUpgradeFor(broken(), none, market(entry('demo', '1.1.0'))), {
    id: 'demo',
    current: '1.0.0',
    latest: '1.1.0',
    install: { repo: 'o/market', id: 'demo' },
  })
  assert.equal(brokenUpgradeFor(broken(), none, market(entry('demo', '1.0.0'))), undefined)
  // 清单坏了、版本读不出来：市场里那一份就能换上
  assert.equal(brokenUpgradeFor(broken({ version: '' }), none, market(entry('demo', '1.0.0')))?.latest, '1.0.0')
  // 从别的仓库装的：只看检查更新的结果，不拿这个市场的来比
  const other = broken({ source: { kind: 'github', ref: 'me/fork' } })
  assert.equal(brokenUpgradeFor(other, none, market(entry('demo', '9.0.0'))), undefined)
  const found = { id: 'demo', current: '1.0.0', latest: '1.2.0', install: { repo: 'me/fork', id: 'demo' } }
  assert.equal(brokenUpgradeFor(other, new Map([['demo', found]]), undefined), found)
})

test('要升级面板的、已经下线的：有新版也不给「升级插件」，换了照样加载不了', () => {
  for (const fix of ['panel', 'retired'] as BrokenFix[])
    assert.equal(brokenUpgradeFor(broken({ fix }), none, market(entry('demo', '2.0.0'))), undefined, fix)
})

test('压缩包装的、安装记录丢了的：能换成市场里的新版，但不算「有新版本」；链接的本机目录不提', () => {
  const m = market(entry('demo', '1.1.0'))
  for (const source of [{ kind: 'zip' as const, ref: 'a.zip' }, undefined]) {
    assert.equal(brokenUpgradeFor(broken({ source }), none, m), undefined)
    assert.deepEqual(marketSwapFor(broken({ source }), m)?.install, { repo: 'o/market', id: 'demo' })
  }
  assert.equal(marketSwapFor(broken({ source: { kind: 'dir', ref: '/x' } }), m), undefined)
  assert.equal(marketSwapFor(broken(), m), undefined, '从 GitHub 装的走升级')
})

test('包坏了的：市场里同一版也给重新安装——「可安装」里不再列它，卡片上不给就没有地方能重装了', () => {
  const m = market(entry('demo', '1.0.0'))
  // 刚装完就断电，安装记录写成了空文件：版本读得出来、来源没了
  const lost = broken({ fix: 'package', source: undefined })
  assert.deepEqual(marketSwapFor(lost, m)?.install, { repo: 'o/market', id: 'demo' })
  const hurt = broken({ fix: 'package' })
  assert.equal(marketSwapFor(hurt, m)?.latest, '1.0.0')
  assert.equal(brokenUpgradeFor(hurt, none, m), undefined, '不是新版本，不算进「有新版本」')
  assert.match(brokenAdvice(hurt, undefined, marketSwapFor(hurt, m)), /重新安装/)
  assert.equal(listedAsAvailable(m.plugins![0], [], [hurt], m), false)
  // 别的仓库装的、和面板不兼容的：同一版换了没用或来源不对
  assert.equal(marketSwapFor(broken({ fix: 'package', source: { kind: 'github', ref: 'me/fork' } }), m), undefined)
  assert.equal(marketSwapFor(broken({ source: undefined }), m), undefined)
})

test('「可安装」：装着的、卡片上能升级的不重复列；链接的本机目录、别的仓库装的留着，不然换不成市场版', () => {
  const m = market(entry('demo', '1.1.0'))
  const listed = (b?: BrokenPlugin, rows: PluginRow[] = []) => listedAsAvailable(m.plugins![0], rows, b ? [b] : [], m)
  assert.equal(listed(), true)
  assert.equal(listed(undefined, [row('demo', '1.0.0')]), false)
  assert.equal(listed(broken()), false)
  assert.equal(listed(broken({ source: { kind: 'zip', ref: 'a.zip' } })), false)
  assert.equal(listed(broken({ source: { kind: 'dir', ref: '/x' } })), true)
  assert.equal(listed(broken({ source: { kind: 'github', ref: 'me/fork' } })), true)
})

test('卡片上的说明：每种都写明下一步，不叫人删；要升级面板的不提升级插件', () => {
  const up = { id: 'demo', current: '1.0.0', latest: '1.1.0', install: { repo: 'o/market', id: 'demo' } }
  assert.match(brokenAdvice(broken(), up), /数据和参数都保留/)
  assert.match(brokenAdvice(broken()), /「刷新」.*先留着/)
  assert.match(brokenAdvice(broken({ fix: 'panel' }), up), /升级面板后它会自动恢复/)
  assert.match(brokenAdvice(broken({ fix: 'unsure' })), /「刷新」.*升级面板/)
  assert.match(brokenAdvice(broken({ fix: 'requires' })), /依赖的插件/)
  const linked = broken({ source: { kind: 'dir', ref: '/x' } })
  assert.match(brokenAdvice(linked), /重新构建.*「重新链接」/)
  assert.doesNotMatch(brokenAdvice(linked, undefined, undefined, market(entry('other', '1.0.0'))), /可安装/)
  assert.match(brokenAdvice(linked, undefined, undefined, market(entry('demo', '1.0.0'))), /可安装/)
  assert.match(brokenAdvice(broken({ source: { kind: 'zip', ref: 'a.zip' } })), /压缩包/)
  assert.match(brokenAdvice(broken({ source: { kind: 'zip', ref: 'a.zip' } }), undefined, up), /换成它/)
  assert.match(brokenAdvice(broken({ wrap: 'o/upstream' })), /重新包装/)
})

test('正常的插件照旧：检查更新的结果优先，其次比市场列表', () => {
  const m = market(entry('demo', '1.1.0'))
  assert.equal(upgradeFor(upgradableRow(row('demo', '1.0.0')), none, m)?.latest, '1.1.0')
  assert.equal(upgradeFor(upgradableRow(row('demo', '1.1.0')), none, m), undefined)
})

test('重读插件列表后：没加载起来的插件的更新提示留着，升好了才去掉', async () => {
  const u = { id: 'demo', current: '1.0.0', latest: '1.1.0', install: { repo: 'o/market', id: 'demo' } }
  mock.method(pluginApi, 'updates', async () => ({ updates: [u], errors: [], checkedAt: 'now' }))
  await checkUpdates()
  pruneUpdates([], [broken()])
  assert.equal(pluginUpdatesState().updates.size, 1)
  pruneUpdates([row('demo', '1.1.0')], [])
  assert.equal(pluginUpdatesState().updates.size, 0)
})
