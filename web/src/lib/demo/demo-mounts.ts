/**
 * 演示版的「挂载到 Agent」和面板目录的 AGENTS.md（契约 shared/api-contract/mounts.ts、shared-doc.ts，ADR 0108）。
 * 没有本机文件：挂没挂、通用约定和技能勾选记在内存里；块、技能行和整份文件用 shared 里和正式后端同一份逻辑算
 */
import { CLIS } from '@shared/clis'
import { mountBlock } from '@shared/mounts/block'
import { MountBody, type MountRow, type MountStatus } from '@shared/mounts/schema'
import { composeSharedDoc } from '@shared/shared-doc/compose'
import { sharedRulesTemplate } from '@shared/shared-doc/rules'
import { SharedDocSave, type SharedDocState } from '@shared/shared-doc/schema'
import { sharedSkillRow } from '@shared/shared-doc/skill-row'

const HOME = '/home/demo'
const DOC = `${HOME}/.agent-panel/shared/AGENTS.md`
const expand = (p: string) => p.replace(/\$\{\w+:-([^}]*)\}/g, '$1').replace(/^~/, HOME)

/** 预置：Claude Code 挂着，Codex 的块被手改过（演示版里能看到「先问再动」） */
const status = new Map<string, MountStatus>([
  ['claude', 'mounted'],
  ['codex', 'changed'],
])
let body: string | undefined
let skillsOff: string[] = []

function rows(): MountRow[] {
  return CLIS.filter((d) => d.globalDoc).map((d) => {
    const block = mountBlock({
      docPath: d.globalDocImport ? DOC.replace(HOME, '~') : DOC,
      importSyntax: d.globalDocImport,
    })
    const st = status.get(d.id) ?? 'unmounted'
    return {
      cli: d.id,
      name: d.name,
      file: expand(d.globalDoc!),
      style: d.globalDocImport ? 'import' : 'pointer',
      status: st,
      installed: true,
      block,
      ...(st === 'changed' && { current: block.replace('开始任何任务之前，', '') }),
      ...(st !== 'unmounted' && { at: '2026-12-18T02:00:00.000Z' }),
    }
  })
}

export function demoMounts(method: string, sub: string | undefined, raw: unknown): unknown {
  if (method === 'GET') return { rows: rows() }
  if (sub === 'unmount-all') {
    for (const [cli, st] of status) if (st !== 'changed') status.delete(cli)
    return { rows: rows() }
  }
  const b = MountBody.parse(raw)
  if (status.get(b.cli) === 'changed' && !b.force) throw new Error('文件里面板的那一段被改过了，确认后再继续')
  if (sub === 'mount') status.set(b.cli, 'mounted')
  else status.delete(b.cli)
  return { rows: rows() }
}

export function demoSharedDoc(
  method: string,
  raw: unknown,
  skills: { name: string; category: string; md: string }[],
): SharedDocState {
  if (method === 'PUT') {
    const s = SharedDocSave.parse(raw)
    if (s.body === null) body = undefined
    else if (s.body !== undefined) body = s.body
    if (s.skillsOff) skillsOff = s.skillsOff
  }
  const off = new Set(skillsOff)
  const list = skills
    .map((s) =>
      sharedSkillRow(
        { name: s.name, source: 'builtin', dir: `/opt/agent-panel/skills/${s.category}/${s.name}`, md: s.md },
        off,
      ),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
  const template = sharedRulesTemplate()
  return {
    path: DOC,
    body: body ?? template,
    template,
    custom: body !== undefined,
    skills: list,
    content: composeSharedDoc(
      body ?? template,
      list.filter((s) => s.listed),
    ),
  }
}
