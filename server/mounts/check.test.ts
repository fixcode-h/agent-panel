/** 启动检查的提醒（ADR 0113）：同一个问题只提醒一次，变了再说，好了再坏也会再说 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { MountAgentRow, MountProblem } from '../../shared/mounts/schema.ts'
import { newAlerts } from './check.ts'

const row = (cli: string, problems: MountProblem[], at: string | undefined = '2026') =>
  ({ cli, name: cli, problems, at }) as MountAgentRow
const missing: MountProblem = { code: 'missing', file: '/c/settings.json', detail: 'enabledPlugins' }

test('同一个问题只提醒一次；换了问题、好了再坏都会再提醒', () => {
  let told: Record<string, string> = {}
  const step = (rows: MountAgentRow[]) => {
    const r = newAlerts(rows, told)
    told = r.told
    return r.alerts.map((a) => `${a.cli}:${a.codes.join()}`)
  }
  assert.deepEqual(step([row('claude', [missing]), row('codex', [])]), ['claude:missing'])
  assert.deepEqual(step([row('claude', [missing]), row('codex', [])]), [])
  const bad = (detail: string): MountProblem => ({ code: 'unreadable', file: '/x/config.toml', detail })
  assert.deepEqual(step([row('claude', [missing]), row('codex', [bad('line 1')])]), ['codex:unreadable'])
  // 用户改到一半，每次报错的位置都不一样：还是同一件事
  assert.deepEqual(step([row('claude', [missing]), row('codex', [bad('line 9')])]), [])
  assert.deepEqual(step([row('claude', [missing, { ...missing, code: 'changed' }])]), ['claude:missing,changed'])
  assert.deepEqual(step([row('claude', [])]), [])
  assert.deepEqual(step([row('claude', [missing])]), ['claude:missing'])
  // 没挂的（文件里有别的数据目录写的标记）不弹
  assert.deepEqual(newAlerts([{ ...row('codex', [{ code: 'extra', file: '/x' }]), at: undefined }], {}).alerts, [])
})
