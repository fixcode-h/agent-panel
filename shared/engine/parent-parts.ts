/**
 * 父对话每轮提示里按父对话模式（shared/parent-modes）换的段落：现有子对话的列表两种模式共用，
 * 「全能」的定位一段在这里（协调器那一大段还在 engine 的 conversationPrompt 里）。
 * 放在单独的文件里：shared/engine/index.ts 的 conversationPrompt 是长函数，不许再变长
 */
import { clip } from '../text.ts'
import type { EngineHost } from './host.ts'

type ChildRow = Awaited<ReturnType<NonNullable<EngineHost['listConversations']>>>[number]

/** 父对话每轮提示里列出的已完成子对话个数（最近完成的几个），更早的用 list_conversations 查 */
const RECENT_DONE_CHILDREN = 8

/** 列进提示词的子对话。先记成看过（childNews）再取列表：顺序反过来的话，两步之间变了的那一次就没人告诉它了 */
export async function listKids(host: Pick<EngineHost, 'listConversations' | 'childNews'>): Promise<ChildRow[]> {
  if (!host.listConversations) return []
  await host.childNews?.()
  return host.listConversations()
}

/**
 * 「现有子对话」一段。已完成的只列最近几个：子对话越开越多，每一轮都把几十个早就做完的整份列一遍，
 * 父对话判断新消息交给谁时用不上那么早的；要找更早的用 list_conversations。
 * 这一段按全文记指纹（shared/prompt/delta.ts），逐分钟变的「最后活动 N 分钟前」会让整段每轮重发，不放进来。
 * 卡住了面板会自动询问、重启（ADR 0036），父对话要看多久没输出时用 list_conversations 查
 */
export function childrenSection(all: ChildRow[]) {
  const done = all.filter((c) => c.resolved).sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0))
  const hidden = new Set(done.slice(RECENT_DONE_CHILDREN).map((c) => c.id))
  const list = all.filter((c) => !hidden.has(c.id))
  const rows = list.length
    ? list
        .map(
          (c) =>
            `- ${c.id}｜${c.title}｜${c.busy ? '执行中' : c.status}${c.waiting ? `｜${c.waiting}` : ''}${c.stage ? `｜阶段：${c.stage}` : ''}：${clip(c.summary, 200) || '（还没有结果）'}`,
        )
        .join('\n')
    : '（还没有子对话）'
  const more = hidden.size ? `\n（另有 ${hidden.size} 个更早完成的子对话没列出，需要时用 list_conversations 查）` : ''
  return `## 现有子对话\n${rows}${more}`
}

/**
 * 「全能」父对话的定位：什么都自己做，只在用户分配时开子对话。
 * 没有子对话时不列子对话、不讲收尾，提示词保持短（原汁原味用 CLI 的意思）
 */
export async function soloParentParts(
  host: Pick<EngineHost, 'listConversations' | 'childNews' | 'branch'>,
): Promise<string[]> {
  const kids = await listKids(host).catch(() => [])
  const where = host.branch ? `你在项目目录的当前分支「${host.branch}」上直接改。` : '你在项目目录里直接改。'
  const position = `## 你的定位：全能主对话
你是这个项目的主对话，什么都自己做：读代码、写设计文档、改代码、编译、测试、本地提交。${where}推送、PR、合并主干按上面「授权情况」一节做。
- 这个对话没有工作流，也不派面板的子任务；只读调研、并行查找你有自带的子代理就用它，没有就自己查。
- 子对话只在用户分配时开：消息里有「用户分配」一节（用户发了 /impl、/review、/sub、/design）时按它用 create_conversation 开；用户用大白话要你交给子对话时照常调用，面板会拦下并说明怎么请用户在卡片上确认。用户没提的不要开。`
  if (!kids.length) return [position]
  const wrap = `## 子对话做完怎么收
- 子对话只剩合回时会发「收尾请求」给你：看它交的验证结果，够了就调用 finish_child（合回、标完成、删它的分支，都是工具调用，不要自己跑 git）；不够就用 send_to_conversation 把要补的交回给它。
- 评审子对话交回的是意见：转给用户，按用户的意思由你自己改，或者用户另外分配子对话去改。
- 子对话报错、失败或被中断要重试：用 send_to_conversation 交回原来那个，不要新建。`
  return [position, childrenSection(kids), wrap]
}
