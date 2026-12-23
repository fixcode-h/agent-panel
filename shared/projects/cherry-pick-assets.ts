/**
 * cherry-pick 时哪些文件算「资源文件」（用户 2026-11-19 定）：资源文件冲突时不解冲突，直接用搬过去的那一版覆盖目标；
 * 代码这类文本文件冲突时才去解。判定按扩展名清单（项目设置里能改，没设时用这份默认的），
 * 清单外的文件只要内容是二进制（开头 8000 字节里有 NUL，和 git 一样）也按资源文件处理：二进制没法按行合
 */

/** 默认的资源文件扩展名：UE 资源、贴图、模型、音视频、字体、表格文档、编译产物和压缩包 */
export const DEFAULT_ASSET_EXTS: readonly string[] = [
  // UE
  '.uasset',
  '.umap',
  '.ubulk',
  '.uexp',
  '.upk',
  '.pak',
  // 贴图
  '.png',
  '.jpg',
  '.jpeg',
  '.tga',
  '.bmp',
  '.gif',
  '.webp',
  '.psd',
  '.dds',
  '.exr',
  '.hdr',
  '.tif',
  '.tiff',
  '.ico',
  // 模型、场景
  '.fbx',
  '.obj',
  '.blend',
  '.max',
  '.ma',
  '.mb',
  '.abc',
  '.gltf',
  '.glb',
  // 音视频
  '.wav',
  '.ogg',
  '.mp3',
  '.mp4',
  '.mov',
  '.bik',
  '.bnk',
  '.wem',
  // 字体
  '.ttf',
  '.otf',
  // 表格、文档
  '.xlsx',
  '.xls',
  '.docx',
  '.pdf',
  // 编译产物、压缩包
  '.dll',
  '.exe',
  '.pdb',
  '.lib',
  '.so',
  '.a',
  '.luac',
  '.zip',
  '.7z',
  '.bin',
]

/**
 * 编译产物和它的源文件：产物按资源文件整个搬过去，源文件是三方合并进目标的（目标原有的不同会留着）。
 * 两条分支上源文件本来就不一样时，合并出来的源文件和搬过去的产物就对不上，得在目标那边重新编译
 * （用户 2026-12-23：.lua 和 .luac 一起提交、一起搬）。以后有别的「源文件 + 产物都进库」的，在这里加一行
 */
const COMPILED: readonly { ext: string; from: string }[] = [{ ext: '.luac', from: '.lua' }]

const partsOf = (file: string) => file.toLowerCase().split(/[\\/]/)

/**
 * file 是编译产物时，从 files 里找它的源文件；不是产物、或 files 里没有对应的源文件时是空数组。
 * 产物常在另一个目录里（Script/UI/Home.lua → ScriptBytecode/PC/UI/Home.luac），所以按文件名认，
 * 同名的有几个时取从后往前目录对得上最多的（并列的都给）
 */
export function compiledSources(file: string, files: readonly string[]): string[] {
  const kind = COMPILED.find((k) => file.toLowerCase().endsWith(k.ext))
  if (!kind) return []
  const want = partsOf(`${file.slice(0, -kind.ext.length)}${kind.from}`).reverse()
  const scored = files
    .map((f) => {
      const have = partsOf(f).reverse()
      const n = want.findIndex((x, i) => x !== have[i])
      return { f, n: n < 0 ? want.length : n }
    })
    .filter((x) => x.n > 0)
  const best = Math.max(0, ...scored.map((x) => x.n))
  return scored.filter((x) => x.n === best).map((x) => x.f)
}

/** 用户填的一项规整成「.小写扩展名」：「uasset」「*.uasset」「.UASSET」都认；填空的、带路径的不要 */
export function normalizeAssetExt(raw: string): string {
  const s = raw.trim().replace(/^\*/, '').toLowerCase()
  if (!s || /[\\/\s]/.test(s)) return ''
  return s.startsWith('.') ? s : `.${s}`
}

/** 输入框里的文字（逗号、顿号、空格、换行分隔）→ 去重后的扩展名清单 */
export function parseAssetExts(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,，、\s]+/)
        .map(normalizeAssetExt)
        .filter(Boolean),
    ),
  ]
}

/** 项目实际用的清单：没设过（undefined）用默认的；设成空数组表示只按「是不是二进制」判断 */
export function assetExtsOf(project: { cherryPickAssets?: string[] } | undefined): string[] {
  const own = project?.cherryPickAssets
  return own ? own.map(normalizeAssetExt).filter(Boolean) : [...DEFAULT_ASSET_EXTS]
}

/** 按扩展名判断一个路径是不是资源文件（内容是不是二进制由调用方另外看） */
export function isAssetPath(file: string, exts: readonly string[]): boolean {
  const name = file.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
  return exts.some((e) => name.endsWith(e) && name.length > e.length)
}
