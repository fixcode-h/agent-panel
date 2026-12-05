/**
 * 从代码行里认出「结构」相关的事实：新定义的函数 / 方法、新出现的状态标记（布尔成员）。
 * 给两处用：改文件前的结构提醒（shared/code/structure-checks.ts，挂在 code-style-check 钩子的表里）、
 * 评审提示词里的「这次改动的结构」（shared/review/structure.ts）。
 *
 * 为什么：Agent 最常见的坏结构是在已经读进来的文件里一轮轮往下堆——新职责、补丁用的布尔标记都塞进同一个类
 * （designs/Agent编码质量-问题分析与方案.md 第 2 节）。用户定（2026-12-05）：不按行数卡，文件长不是问题，
 * 结构合理才是，所以这里只认「新加了函数」「新加了状态标记」这类和结构有关的事实，不量行数。
 * 只按文本认（一种语言一行，新语言只加一行），宁可漏认不误认；不判断好坏，不拦截
 */

export interface StructureLang {
  lang: string
  /** 认哪些文件（按路径） */
  file: RegExp
  /** 这一行定义了一个函数 / 方法：返回名字 */
  fnDef: (line: string) => string | undefined
  /** 这一行声明 / 初始化了一个布尔状态成员：返回名字。只认成员（self. / this. / 类成员声明），局部变量不算 */
  flag?: (line: string) => string | undefined
}

const first = (re: RegExp, line: string) => re.exec(line)?.[1]
const last = (name: string | undefined) => name?.split(/[.:]/).at(-1)

// 这些「名字(」是控制语句，不是方法定义
const KEYWORDS: readonly string[] = [
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'else',
  'do',
  'with',
  'new',
  'typeof',
  'sizeof',
  'delete',
]
const notKeyword = (name: string | undefined) => (name && !KEYWORDS.includes(name) ? name : undefined)

// Lua：function A.B:C(、local function x(、A.b = function(
const LUA_FN = /^\s*function\s+([\w.:]+)\s*\(/
const LUA_LOCAL_FN = /^\s*local\s+function\s+(\w+)\s*\(/
const LUA_ASSIGN_FN = /^\s*[\w.]+\.(\w+)\s*=\s*function\b/
// self.bFoo = true / self.IsFoo = false：b 开头 + 大写、或者赋的就是布尔
const LUA_FLAG = /^\s*self\.(\w+)\s*=\s*(?:true|false)\b/

// TS / JS：function x(、const x = (...) =>、类方法 x(...) {
const TS_FN = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/
const TS_ARROW =
  /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/
const TS_METHOD =
  /^\s+(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^={]+)?\{\s*$/
const TS_FLAG_THIS = /^\s*this\.(\w+)\s*=\s*(?:true|false)\b/
const TS_FLAG_FIELD =
  /^\s+(?:(?:private|public|protected|readonly|static)\s+)*(\w+)\s*(?::\s*boolean)?\s*=\s*(?:true|false)\s*;?\s*$/

// C++ 实现文件：顶格写的 Ret Class::Name( 或 Ret Name(（不以 ; 结尾的才是定义）
const CPP_METHOD = /^[A-Za-z_][\w:<>,\s*&]*?\b\w+::(~?\w+)\s*\([^;]*$/
const CPP_FREE = /^(?:static\s+|inline\s+|FORCEINLINE\s+)*[A-Za-z_][\w:<>,*&]*[\s*&]+(\w+)\s*\([^;]*$/
// C++ 头文件里的布尔成员：bool bFoo; / uint8 bFoo : 1;（UE 写法）
const CPP_FLAG = /^\s*(?:UPROPERTY\([^)]*\)\s*)?(?:bool|uint8)\s+(b[A-Z]\w*)\s*(?::\s*1)?\s*(?:=\s*\w+)?\s*;/

// C#：带访问修饰符的方法定义、bool 字段
const CS_METHOD =
  /^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|sealed|partial)\s+)+[\w<>[\],.?\s]+?\s+(\w+)\s*(?:<[^>]*>)?\s*\([^;]*$/
const CS_FLAG = /^\s*(?:(?:private|public|protected|internal|static|readonly)\s+)*bool\s+(\w+)\s*(?:=\s*\w+)?\s*;/

// Python、Kotlin、Go
const PY_FN = /^\s*(?:async\s+)?def\s+(\w+)\s*\(/
const PY_FLAG = /^\s*self\.(\w+)\s*=\s*(?:True|False)\b/
const KT_FN = /^\s*(?:\w+\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/
const KT_FLAG = /^\s*(?:(?:private|public|protected|internal)\s+)*var\s+(\w+)\s*(?::\s*Boolean)?\s*=\s*(?:true|false)\b/
const GO_FN = /^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\(/

export const STRUCTURE_LANGS: StructureLang[] = [
  {
    lang: 'lua',
    file: /\.lua$/i,
    fnDef: (l) => last(first(LUA_FN, l)) ?? first(LUA_LOCAL_FN, l) ?? first(LUA_ASSIGN_FN, l),
    flag: (l) => first(LUA_FLAG, l),
  },
  {
    lang: 'ts',
    file: /\.(?:[cm]?[jt]sx?)$/i,
    fnDef: (l) => first(TS_FN, l) ?? first(TS_ARROW, l) ?? notKeyword(first(TS_METHOD, l)),
    flag: (l) => first(TS_FLAG_THIS, l) ?? first(TS_FLAG_FIELD, l),
  },
  {
    // 实现文件认函数定义；头文件只认布尔成员（声明在头文件，定义在 .cpp，免得同一个函数算两次）
    lang: 'cpp',
    file: /\.(?:cpp|cc|cxx)$/i,
    fnDef: (l) =>
      /^\s/.test(l) || /^(?:return|else|if|for|while)\b/.test(l)
        ? undefined
        : (first(CPP_METHOD, l) ?? notKeyword(first(CPP_FREE, l))),
  },
  { lang: 'cpp-header', file: /\.(?:h|hh|hpp|hxx)$/i, fnDef: () => undefined, flag: (l) => first(CPP_FLAG, l) },
  { lang: 'csharp', file: /\.cs$/i, fnDef: (l) => notKeyword(first(CS_METHOD, l)), flag: (l) => first(CS_FLAG, l) },
  { lang: 'python', file: /\.py$/i, fnDef: (l) => first(PY_FN, l), flag: (l) => first(PY_FLAG, l) },
  { lang: 'kotlin', file: /\.kts?$/i, fnDef: (l) => first(KT_FN, l), flag: (l) => first(KT_FLAG, l) },
  { lang: 'go', file: /\.go$/i, fnDef: (l) => first(GO_FN, l) },
]

export const structureLangFor = (path: string) => STRUCTURE_LANGS.find((r) => r.file.test(path))

/** 所有能认结构的文件（给检查表的 file 用） */
export const STRUCTURE_FILES = new RegExp(STRUCTURE_LANGS.map((r) => r.file.source).join('|'), 'i')

const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))]

/** 这些行里定义的函数名（按出现顺序、去重） */
export const fnDefsIn = (path: string, lines: string[]) => {
  const r = structureLangFor(path)
  return r ? uniq(lines.map((l) => r.fnDef(l))) : []
}

/** 这些行里的布尔状态成员名 */
export const flagsIn = (path: string, lines: string[]) => {
  const r = structureLangFor(path)
  return r?.flag ? uniq(lines.map((l) => r.flag!(l))) : []
}

/** 名字在原文里出现过（按整词）：出现过的不算新加的 */
export const mentioned = (text: string, name: string) =>
  !!text && new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`).test(text)

/** 只留原文里没出现过的名字 */
export const freshNames = (names: string[], before: string) => names.filter((n) => !mentioned(before, n))
