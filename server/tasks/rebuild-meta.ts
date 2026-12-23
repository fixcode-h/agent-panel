import { stat } from 'node:fs/promises'
import path from 'node:path'
import { convMode } from '../../shared/conv-mode.ts'
import { t } from '../../shared/i18n.ts'
import { Task } from '../../shared/schema.ts'
import { taskTitle } from '../../shared/task.ts'
import { archiveBrokenFile, writeJsonAtomic } from '../store.ts'
import { MSG_JSONL, readMessagesFile } from './messages-file.ts'

/** 启动读任务记录时的补救：记录坏了先留档，丢了（或刚留了档）从对话文件反推一份最小的（调用在 store.ts 的 load） */

/**
 * 能读成 JSON、但过不了任务 schema 的记录：先留档再当「读不出来」处理。
 * 不留档的话，从对话反推的记录会直接把它盖掉：原来那份（可能手修一下还能用）就没了。
 * 返回是否真的留档了：没留档（文件被占着）时调用方不能再往同一个路径写。
 */
export async function archiveBadMeta(file: string, name: string) {
  const size = (await stat(file).catch(() => null))?.size ?? 0
  const broken = await archiveBrokenFile(file, '任务记录格式不对', size)
  console.error(
    broken.archived
      ? `任务记录格式不对，已留档为 ${broken.backup}（按对话内容重建）：${name}`
      : `任务记录格式不对，没能挪进留档目录：${name}`,
  )
  return broken.archived
}

/**
 * 从对话文件反推缺失的任务记录（meta），写盘后放进 map。
 * 返回是否真的重建了。
 *
 * 宁可不重建也不写半截：对话文件本身坏了 / 不是一个消息数组时，把它当作坏文件留档、打日志，
 * 不伪造内容；反推出的记录过不了 schema 校验时也只打日志。
 * 坏文件被挪走后下次启动不会再在目录里看到它，所以不会反复重试。
 *
 * keepExisting：原来的 meta 还在原位（没能留档）时为 true，这时只让它本次可见、不写盘，
 * 不能拿新记录覆盖原来那份可能手修还能用的。
 */
export async function rebuildMeta(
  dir: string,
  projectId: string,
  id: string,
  map: Map<string, Task>,
  keepExisting = false,
): Promise<boolean> {
  const base = path.join(dir, id)
  let res: Awaited<ReturnType<typeof readMessagesFile>>
  try {
    res = await readMessagesFile(base)
  } catch (err) {
    // 文件被杀软 / 索引服务占着（EBUSY / EPERM）或权限不对：这一个任务跳过，不能让整个任务列表崩掉
    console.error(`任务 ${id} 的对话文件读不出来，这次跳过（下次启动会再试）：${String(err)}`)
    return false
  }
  // 名字是 readdir 时看到的，这中间被别的流程挪走了：没什么可重建的
  if (res.state === 'missing' || res.state === 'old') return false
  if (res.state === 'broken') {
    // 坏文件留档：宁可不重建也不伪造内容；挪走后下次启动不会再在目录里看到它，不会反复重试
    const broken = await archiveBrokenFile(base + MSG_JSONL, res.reason, res.bytes)
    console.error(
      broken.archived
        ? `任务 ${id} 的任务记录已丢失，对话文件也损坏（${res.bytes} 字节），无法恢复：已留档为 ${broken.backup}`
        : `任务 ${id} 的任务记录已丢失，对话文件也损坏（${res.bytes} 字节），无法恢复（也没能挪进留档目录）`,
    )
    return false
  }
  const messages = res.messages
  // 空对话没有可恢复的内容：不造一个 0 条消息的空任务（断电后正好可能留下「meta 全 0 + messages 为 []」）
  if (!messages.length) {
    console.error(`任务 ${id} 的任务记录已丢失，对话文件是空的，没有可恢复的内容`)
    return false
  }
  const mtime = new Date()
  const users = messages.filter((m) => m.role === 'user')
  const original = Task.safeParse({
    id,
    projectId,
    // 标题用用户自己写的第一句，没有用户消息时给个能认出来的占位
    title: (users[0] && taskTitle(users[0].text)) || t('恢复的对话'),
    // 工作流快照、节点、运行记录都在丢掉的记录里，只能按对话恢复；在项目里的是 Agent 模式的对话
    mode: convMode({ projectId }),
    // 记录丢了就不知道它当时在干什么：启动后当作被重启打断的旧对话，让用户可以继续
    status: 'stopped',
    stopReason: 'restart',
    createdAt: messages[0]?.at || mtime.toISOString(),
    updatedAt: messages[messages.length - 1]?.at || mtime.toISOString(),
    // 任务记录里只放用户消息，完整对话在消息文件里
    messages: users,
    // 这是真实数据；schema 的默认值是「模拟出来的」，不写会在标题旁标成模拟数据
    simulated: false,
    // 重建出来的对话先当已看过，不要升级成一片未读红点
    turnSeenAt: messages[messages.length - 1]?.at ?? '',
  })
  if (!original.success) {
    console.error(`任务 ${id} 的任务记录已丢失，按对话反推的记录不合法，不重建：${original.error.message}`)
    return false
  }
  if (keepExisting) {
    // 原来的 meta 没能留档、还在原位：这次只让它出现在列表里，不写盘，下次启动再处理那份原文件
    map.set(original.data.id, original.data)
    console.error(`任务 ${id} 已按对话内容恢复（原记录还在原位、没能留档，本次不覆盖）`)
    return true
  }
  try {
    // 写回扫描时的那个目录：不按 projectId 重新算路径，免得目录名不规范时写错地方
    await writeJsonAtomic(path.join(dir, `${id}.json`), original.data)
  } catch (err) {
    // 写不下去也让它本次启动可见：用户至少能把对话打开、导出，下次启动还会再试一次重建
    console.error(`任务 ${id} 的任务记录重建后写盘失败（本次仍可使用）：${String(err)}`)
  }
  map.set(original.data.id, original.data)
  console.error(`任务记录丢失，已从对话内容恢复：${original.data.id}（${original.data.title}）`)
  return true
}
