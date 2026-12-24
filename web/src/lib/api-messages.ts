/** 给对话发消息、交回「等你操作」。从 api.ts 拆出（api.ts 到了行数上限），api 里展开引入 */
import type { Attachment } from '@shared/schema'
import { tasksContract } from '@shared/api-contract/tasks'
import { call } from './api/call'
import { taskActionsContract } from '@shared/api-contract/task-actions'
import { userActionContract } from '@shared/api-contract/user-action'
import { convWaitContract } from '@shared/api-contract/conv-watch'

export const messagesApi = {
  /**
   * 发一条消息。messageId：页面已经按这个 id 在本地插进对话了（待认领），服务端沿用它，
   * 推送和响应到达时按 id 换成真实的一份，不会出现两条。
   * userAction：这条是交回「等你操作」的结果（输入框挂着「交回给」时），服务端收口那件事
   */
  sendMessage: (
    id: string,
    text: string,
    attachments: Attachment[] = [],
    interrupt = false,
    messageId = '',
    userAction = '',
    /** 父对话执行中点了「发给…」直接发给这个子对话：父对话 id，服务端在父对话里留一行记录 */
    via = '',
    /** 工作流运行的流程图里选中节点直接发给它：节点的步骤 id（shared/flow/node-message.ts） */
    node = '',
    /** 回答工作流里的「待你决定」：那条系统消息的 id，服务端标成已回答（shared/flow/ask.ts） */
    flowAsk = '',
  ) =>
    call(tasksContract.send, {
      params: { id },
      body: {
        text,
        attachments,
        interrupt,
        ...(messageId ? { messageId } : {}),
        ...(userAction ? { userAction } : {}),
        ...(via ? { via } : {}),
        ...(node ? { node } : {}),
        ...(flowAsk ? { flowAsk } : {}),
      },
    }),
  /** 工作流停下以后才回答「待你决定」：按这个选择再做一次，返回实际走的路（shared/flow/ask-again.ts） */
  flowAskAgain: (id: string, mid: string, answers: string[]) =>
    call(taskActionsContract.flowAskAgain, { params: { id, mid }, body: { answers } }),
  /** 等你操作：完成了（没有要交回的）/ 做不了（写原因）/ 跳过；交回内容走 sendMessage */
  settleUserAction: (id: string, actionId: string, how: 'done' | 'cannot' | 'skipped', reason = '') =>
    call(userActionContract.settle, { params: { id, aid: actionId }, body: { how, reason } }),
  /** 等你操作带到达条件时「录一段给它」：请插件开始录用户接下来的操作，返回给人看的说明 */
  recordUserAction: (id: string, actionId: string) =>
    call(userActionContract.record, { params: { id, aid: actionId }, body: {} }),
  /** 对话等待条：已经好了继续（force）/ 不等了继续（skip）/ 撤掉不叫醒（cancel），ADR 0099 */
  settleWait: (id: string, waitId: string, how: 'force' | 'skip' | 'cancel') =>
    call(convWaitContract.settle, { params: { id, wid: waitId }, body: { do: how } }),
}
