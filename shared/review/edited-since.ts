import type { TaskMessage } from '../schema.ts'

/**
 * 上次被父对话验收（合回）之后，这个对话还有没有改过文件（碰杯复盘 A5）。
 * 共用目录（P4、没有版本管理）的改动清单会一直留着已经验收过的文件，评审门禁只看清单不空，
 * 于是合回之后只回答了几个问题、一行没改的一轮也被要求再派一次评审。
 * 只认真改文件的调用（kind 为 edit）和 git 仓库里每轮记下的改动，跑命令不算：测试、编译不改代码。
 */
export function editedSince(messages: Pick<TaskMessage, 'role' | 'at' | 'tools' | 'turnChanges'>[], since: string) {
  return messages.some(
    (m) =>
      m.at > since && m.role === 'agent' && (m.tools.some((x) => x.kind === 'edit') || !!m.turnChanges?.files.length),
  )
}
