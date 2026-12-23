/**
 * 「要先 resolve」：文件签出着的时候用户同步到了别人提交的新版本，P4 只换了记录、不动本地内容，等人来合并。
 * 这时 have 已经等于 head，按「落后」查不出来；不 resolve 又提交不了。状态、待提交列表、分 changelist、撤销都看这里
 */

/** fstat 的字段名要带上它；还没 resolve 的那条记录里才有这个键，值是空的（resolve 完键名变成 resolved） */
export const UNRESOLVED = 'unresolved'
export const isUnresolved = (rec: Record<string, string>) => UNRESOLVED in rec

/** 给 Agent 的下一步：合并要看两边的内容，由用户做，面板和 Agent 都不替他 resolve */
export const RESOLVE_NEXT =
  '同步到了别人提交的新版本、还没 resolve，本地内容里没有对方的改动，提交前要先 resolve。你不 resolve，把这句原样告诉用户：在 P4V 里对这些文件点 Resolve，或跑 p4 resolve'
