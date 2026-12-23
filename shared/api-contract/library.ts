/**
 * Skills / 命令库和项目里的技能的接口契约（写法见 ./define.ts；服务端 server/library.ts 的 /library/*、
 * server/projects 的 /project-skills/*）。生效方式、复制到面板在 ./skills.ts，「安装到 Agent」在 ./agent-skills.ts
 */
import { z } from 'zod'
import type { BundledSkill, LibraryCli, LibraryEntryContent, LibraryFile, LibraryItem } from '../library.ts'
import type { ProjectSkillsView } from '../projects/skills.ts'
import { endpoint, shaped } from './define.ts'

const Kind = z.enum(['skill', 'command'])
const Ok = z.object({ ok: z.boolean() })
/** 库里的一项：哪个 Agent、技能还是命令、名字 */
const Item = z.object({ cli: z.string(), kind: Kind, name: z.string() })
/** 技能文件夹里的一个附带文件 */
const Entry = Item.extend({ path: z.string() })
const File = shaped<LibraryFile>(z.looseObject({ content: z.string(), files: z.array(z.string()) }))
const EntryContent = shaped<LibraryEntryContent>(
  z.looseObject({ path: z.string(), exists: z.boolean(), content: z.string(), size: z.number() }),
)

export const libraryContract = {
  /** 查询参数 kind：skill / command */
  list: endpoint({
    method: 'GET',
    path: '/library',
    res: shaped<{ clis: LibraryCli[]; items: LibraryItem[] }>(
      z.looseObject({
        clis: z.array(z.looseObject({ id: z.string(), name: z.string() })),
        items: z.array(z.looseObject({ cli: z.string(), kind: Kind, name: z.string(), path: z.string() })),
      }),
    ),
  }),
  /** 面板自带的 Skill */
  bundled: endpoint({
    method: 'GET',
    path: '/library/bundled',
    res: shaped<{ items: BundledSkill[] }>(
      z.looseObject({ items: z.array(z.looseObject({ name: z.string(), category: z.string() })) }),
    ),
  }),
  /** 自带 Skill 的文件内容（只读）；查询参数 name、path（空读 SKILL.md） */
  bundledEntry: endpoint({ method: 'GET', path: '/library/bundled/entry', res: EntryContent }),
  /** 主文件和文件树；查询参数 cli、kind、name */
  file: endpoint({ method: 'GET', path: '/library/file', res: File }),
  saveFile: endpoint({
    method: 'PUT',
    path: '/library/file',
    body: Item.extend({ content: z.string(), create: z.boolean().optional() }),
    res: Ok,
  }),
  /** 查询参数 cli、kind、name */
  deleteFile: endpoint({ method: 'DELETE', path: '/library/file', res: Ok }),
  /** 单个附带文件；查询参数 cli、kind、name、path */
  entry: endpoint({ method: 'GET', path: '/library/entry', res: EntryContent }),
  saveEntry: endpoint({
    method: 'PUT',
    path: '/library/entry',
    body: Entry.extend({ content: z.string(), create: z.boolean().optional() }),
    res: Ok,
  }),
  /** 查询参数 cli、kind、name、path */
  deleteEntry: endpoint({ method: 'DELETE', path: '/library/entry', res: Ok }),
  renameEntry: endpoint({
    method: 'POST',
    path: '/library/entry/rename',
    body: Item.extend({ from: z.string(), to: z.string(), overwrite: z.boolean().optional() }),
    res: Ok,
  }),
  mkdirEntry: endpoint({ method: 'POST', path: '/library/entry/mkdir', body: Entry, res: Ok }),
}

/** 项目里的一个技能：哪个项目、放在哪个目录、名字 */
const ProjectSkill = z.object({ projectId: z.string(), repo: z.string(), name: z.string() })
/** 磁盘上做好了、只是没记进 P4 时给用户看的一句（提交前要自己补上） */
const untracked = z.string().optional()

export const projectSkillsContract = {
  /** 查询参数 projectId */
  list: endpoint({
    method: 'GET',
    path: '/project-skills',
    res: shaped<ProjectSkillsView>(
      z.looseObject({ path: z.string(), repos: z.array(z.looseObject({})), skills: z.array(z.looseObject({})) }),
    ),
  }),
  /** 查询参数 projectId、repo、name */
  file: endpoint({ method: 'GET', path: '/project-skills/file', res: File }),
  save: endpoint({
    method: 'PUT',
    path: '/project-skills/file',
    body: ProjectSkill.extend({ content: z.string() }),
    res: z.object({ ok: z.boolean(), dir: z.string(), untracked }),
  }),
  create: endpoint({
    method: 'POST',
    path: '/project-skills',
    body: ProjectSkill.extend({ description: z.string().optional() }),
    res: z.looseObject({ dir: z.string(), untracked }),
  }),
  /** 查询参数 projectId、repo、name */
  remove: endpoint({ method: 'DELETE', path: '/project-skills/file', res: Ok.extend({ untracked }) }),
}
