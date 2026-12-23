/**
 * 提问面板里选了、还没提交的回答。面板嵌在对话里时会被重新挂载（节点跑完重排、流程图跟到下一个节点、
 * 节点收起展开），选择只放在组件里就没了：按问题的键留在内存里，挂回来接着选。交出去或关掉时由调用方清掉
 */
export interface Answer {
  picked: number[]
  /** 自己输入的 */
  text: string
  /** 选中了「自己输入」 */
  own: boolean
}

export interface QuestionDraft {
  /** 停在第几个问题 */
  at: number
  answers: Answer[]
}

const drafts = new Map<string, QuestionDraft>()

export const questionDraft = (key: string) => drafts.get(key)
export const keepQuestionDraft = (key: string, d: QuestionDraft) => void drafts.set(key, d)
export const dropQuestionDraft = (key: string) => void drafts.delete(key)
