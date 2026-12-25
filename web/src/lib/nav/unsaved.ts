import { useEffect } from 'react'

/**
 * 现在界面上有没有写了还没保存的：带自己跳到别的页面的按钮，跳之前先看它，有就提示先保存，不把用户写的丢掉。
 * 谁有草稿谁登记（useUnsaved），不用一层一层把「改过没有」传给每个按钮：弹窗底下那一页的草稿、另一个页签里的表单也算得到
 */
let count = 0 // 模块状态：会话，现在挂着几份没保存的

/** on：这一份草稿现在改过、还没保存。组件卸掉就不算了 */
export function useUnsaved(on: boolean) {
  useEffect(() => {
    if (!on) return
    count++
    return () => void count--
  }, [on])
}

export const hasUnsaved = () => count > 0
