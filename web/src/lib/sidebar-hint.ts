/**
 * 侧栏一行收起时的悬停提示：名字 + 圆点提示 + chip 文案，没有的那个不留分隔符。
 *
 * 单拎出来是为了能单测「部署差异」和「有新版本」同时存在时两条都还在——
 * 界面检查不好构造两个都有的场景（要真的有新版本）。
 */
export function rowTip(label: string, dot?: string, badge?: string) {
  return [label, dot, badge].filter(Boolean).join(' · ')
}
