import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-caches-'))
process.env.AGENT_PANEL_DATA = DATA
after(() => rmSync(DATA, { recursive: true, force: true }))

const { swapData } = await import('./import.ts')
const { readHooks, setBuiltin } = await import('../hooks/store.ts')
const { isProjectSkill } = await import('../skills/config.ts')
const { installedHash } = await import('../skills/installed-record.ts')
const { isRecorded } = await import('../skills/agent-install.ts')
const { visibleFindings } = await import('../config-scan.ts')
const { loadAgentAliases } = await import('../agent-aliases.ts')
const { resolveDocGroup } = await import('../docs/group.ts')
const { aliasAgent } = await import('../../shared/schema.ts')
const { ignoreKey } = await import('../../shared/config-scan/index.ts')
const { docGroupKey } = await import('../../shared/doc-root.ts')
const { setBranchProbe } = await import('../docs/branch-probe.ts')
// 不去问机器上有没有 p4
setBranchProbe(async () => '')

const install = (name: string) => path.join(DATA, 'agents-home', name)
const finding = (rule: string) => ({ rule, level: 'high', file: 'a.sh', line: 1, snippet: rule }) as never
const project = path.join(DATA, 'work', 'Main', 'demo')

/** 一份配置：每个文件里都写着是哪一份（who） */
function put(root: string, who: string) {
  const files: Record<string, unknown> = {
    'config/hooks.json': { projects: { [who]: { x: true } } },
    'config/skill-activation.json': { project: [who] },
    'config/bundled-skills-installed.json': { demo: who },
    'config/agent-installs.json': [
      { skill: who, agent: 'codex', dir: install(who), source: 'bundled', hash: 'h', at: '' },
    ],
    'config/config-scan-ignore.json': { keys: [ignoreKey({ rule: who, file: 'a.sh', snippet: who }, '')] },
    'config/agent-aliases.json': { [who]: 'main' },
    'projects/doc-groups.json': {
      [docGroupKey(project, 'p4')]: { root: path.join(DATA, 'docs', who), manual: true, branches: {}, migrated: {} },
    },
  }
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), JSON.stringify(data))
  }
}

test('还原备份、换回旧数据不重启面板：内存里读过的配置都按换上的那份，下一次保存不把旧的写回去', async () => {
  put(DATA, 'old')
  mkdirSync(project, { recursive: true })
  loadAgentAliases()
  const seen = async () => ({
    hooks: Object.keys((await readHooks()).projects),
    skill: ['old', 'new'].filter(isProjectSkill),
    installed: installedHash('demo'),
    ledger: [await isRecorded(install('old')), await isRecorded(install('new'))],
    findings: (await visibleFindings([finding('old'), finding('new')], '')).map((f) => f.rule),
    aliases: ['old', 'new'].map(aliasAgent),
    docs: path.basename((await resolveDocGroup(project, 'p4')).root),
  })
  assert.deepEqual(await seen(), {
    hooks: ['old'],
    skill: ['old'],
    installed: 'old',
    ledger: [true, false],
    findings: ['new'],
    aliases: ['main', 'new'],
    docs: 'old',
  })
  await swapData({
    why: 'restore',
    kinds: ['config', 'projects'],
    paths: ['config', 'projects'],
    fill: async (root) => put(root, 'new'),
  })
  assert.deepEqual(await seen(), {
    hooks: ['new'],
    skill: ['new'],
    // 记着本机 Agent 目录里装了什么的账本不跟着换（machine-files.ts）
    installed: 'old',
    ledger: [true, false],
    findings: ['old'],
    aliases: ['old', 'main'],
    docs: 'new',
  })
  await setBuiltin('git-force', false)
  assert.deepEqual(
    Object.keys(JSON.parse(readFileSync(path.join(DATA, 'config', 'hooks.json'), 'utf8')).projects),
    ['new'],
    '改一项保存下来的是换上的那份',
  )
})
