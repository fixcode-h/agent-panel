/**
 * 各 Agent 的技能目录注册表（ADR 0100）：「安装到 Agent」装到哪、一个目录有哪些 Agent 会读。
 * 不另写一张表，全部从 CLI 定义的 skills 字段算（shared/clis/*.json），代码不按 CLI 名字写分支。
 * 面板自己从不往这些目录放技能（技能放数据目录 bundled-skills/，每轮按会话交给 CLI），只有用户点了「安装到 Agent」才写
 */
import type { CliDefinition } from '../clis.ts'

type Def = Pick<CliDefinition, 'id' | 'name' | 'skills'>

/** 「安装到 Agent」装到的目录（未展开 ~）：定义里的 install，没写用 user[0]；都没有时这个 Agent 不能装 */
export const installDirOf = (d: Def) => d.skills.install ?? d.skills.user[0] ?? ''

/** 这个 Agent 会读的用户级目录（未展开 ~）：user 加上 install */
export const readDirsOf = (d: Def) => [...new Set([...d.skills.user, ...(d.skills.install ? [d.skills.install] : [])])]

/** 读这个目录（未展开 ~ 的写法）的 Agent：装到共读目录时提示「X、Y 也会读」 */
export const skillDirReaders = (defs: readonly Def[], dir: string) =>
  defs.filter((d) => readDirsOf(d).includes(dir)).map((d) => d.id)
