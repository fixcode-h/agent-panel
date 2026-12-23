/** 英文词典的一部分，键是中文原文：改完自动校验（ADR 0086）——自建工具的「用途」页、调用记录里的校验行 */
export const EN_VERIFY_APPLY: Record<string, string> = {
  用途: 'Role',
  '普通工具（由 Agent 自己调）': 'Regular tool (the agent calls it)',
  '校验：改完对得上的文件后面板自己跑': 'Check: the panel runs it after matching files are edited',
  '选了校验，Agent 改完文件后面板自己跑它': 'With the check role, the panel runs it itself after the agent edits files',
  '编译：项目自己的编译脚本': "Build: the project's own build script",
  '校验工具要是只读的：在「影响和输出」里把影响改成只读。':
    'Check tools must be read-only: set the effect to read-only under "Effect and output".',
  改了哪些文件要查: 'Files to check',
  '相对项目根，** 表示任意层；只把报错推给 Agent，没报错不打扰':
    'Relative to the project root, ** matches any depth. Only errors are sent to the agent; a clean check stays quiet',
  改过的文件填进哪个参数: 'Parameter for the edited files',
  '不选时用第一个路径参数；没有参数就不带文件跑一次':
    'Defaults to the first path parameter; with no parameters it runs once without files',
  '自动（{name}）': 'Automatic ({name})',
  不带文件: 'no files',
  写成清单文件一次查完: 'Pass a list file and check them all at once',
  '一行一个路径；不开时按文件一个个跑': 'One path per line; when off, files are checked one by one',
  顶替的程序: 'Replaces programs',
  'Agent 自己跑这些程序时，提醒它改用这个工具；只写程序名，如 luac':
    'When the agent runs one of these programs itself, it is reminded to use this tool. Program names only, such as luac',
  '{n} 个文件：{files}': '{n} files: {files}',
  '日志 {file}': 'log {file}',
  '{n} 处报错': '{n} {n|error|errors}',
  没通过: 'failed',
  没跑起来: "couldn't start",
  '校验 · {tool} · {result}': 'Check · {tool} · {result}',
  '面板自己跑（改完自动校验）': 'Run by the panel (check after edits)',
}
