import { useNav } from '@/lib/data'

/** 从别的页跳到「挂载到 Agent」时要定位到哪一条；挂载页读到、滚过去以后清掉 */
// 模块状态：两个页面之间递一次的便条，设置弹窗只认分类，带不过去更细的位置
let wanted: string | undefined

export const mountFocus = () => wanted
export const clearMountFocus = () => {
  wanted = undefined
}

/** 打开设置 →「挂载到 Agent」；给了条目就展开它所在的分类、滚过去 */
export function useOpenMounts() {
  const { openSettings } = useNav()
  return (item?: string) => {
    wanted = item
    openSettings('mounts')
  }
}
