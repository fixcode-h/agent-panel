/**
 * 列了可选值的参数（工具的 action、mode、unsaved……）必须就是其中一个（ADR 0114）。
 * 归哪一行按参数算，工具里再按同样的参数分支，两边对「不像样的值」理解可能不一样：action 写成 ['list']，
 * 按字面认是只读的 list，工具里 === 'list' 不成立就真的去调了。对外的说明里列着能写什么，写别的直接退回
 */
const choicesOf = (prop: unknown): readonly unknown[] | undefined => {
  const list = (prop as { enum?: unknown } | null | undefined)?.enum
  return Array.isArray(list) ? list : undefined
}

/** 没问题返回 undefined；空着的（null、空字符串）当没写 */
export function wrongChoice(schema: Record<string, unknown>, args: Record<string, unknown>): string | undefined {
  const props = (schema.properties ?? {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === '') continue
    const choices = Object.hasOwn(props, key) ? choicesOf(props[key]) : undefined
    if (choices && !choices.includes(value)) return `没有执行：${key} 只能写 ${choices.join(' / ')} 其中一个。`
  }
  return undefined
}
