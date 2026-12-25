/** 输入框里的列表：逗号、顿号、换行都能分隔（路径里可能有空格，不按空格拆） */
export const splitList = (s: string) =>
  s
    .split(/[,，、\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
