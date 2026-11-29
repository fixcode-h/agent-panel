/**
 * 会影响 C++ / UE 编译结果的文件：源码、头文件、模块和目标的 .cs、工程和插件清单。
 * 编译期间改了别的（文档、.uasset、Python 脚本、贴图）不会让编译结果变得不准，
 * 「跑的期间文件被改过」的提醒不该算它们（2026-11-29 实跑分析 3.4：别的对话改材质、自己等编译时写文档，都被报成结果可能不准）
 */
const COMPILE_INPUT = /\.(?:h|hh|hpp|hxx|inl|ipp|c|cc|cpp|cxx|ixx|cppm|cs|uproject|uplugin|rc|def)$/i

export const isCompileInput = (file: string) => COMPILE_INPUT.test(file)
