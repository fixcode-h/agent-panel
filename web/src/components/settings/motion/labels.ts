import { t } from '@shared/i18n'
import type { MotionId, MotionLevel } from '@shared/motion/registry'

/** 动效的显示名和一句话说明：静态写出来，文案检查才认得 */
export const motionLabel = (id: MotionId) =>
  ({
    popup: t('弹窗、菜单、抽屉'),
    collapse: t('展开和折叠'),
    tabs: t('页签滑块'),
    page: t('切换页面'),
    list: t('列表增删'),
    skeleton: t('加载骨架'),
    state: t('状态变化'),
    press: t('按压和悬停'),
    stagger: t('子项依次浮现'),
    number: t('数字滚动'),
    loops: t('等待中的循环动画'),
  })[id]

export const motionDesc = (id: MotionId) =>
  ({
    popup: t('从点开的位置缩放出来，关闭时更快收回'),
    collapse: t('高度过渡，内容晚一点淡入'),
    tabs: t('页签、分段切换的选中条滑到新位置'),
    page: t('换页、换对话时内容轻微上浮淡入，不拖慢切换'),
    list: t('新的一行浮入并亮一下；删除、归档的一行先收起再消失'),
    skeleton: t('数据还没回来时显示占位行，代替空白'),
    state: t('状态标签换色时淡入，外圈亮一下'),
    press: t('按钮按下回弹、开关弹簧'),
    stagger: t('展开树和分组时子项一个接一个出现'),
    number: t('计数、统计数字从旧值滚到新值'),
    loops: t('思考流光、等待点、运行中呼吸、流程连线'),
  })[id]

export const motionLevelLabel = (l: MotionLevel) =>
  ({ off: t('关闭'), lite: t('精简'), standard: t('标准'), rich: t('丰富') })[l]
