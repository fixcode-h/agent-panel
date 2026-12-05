/**
 * 输入框里一个附件的状态和显示。
 *
 * 附件加进来马上显示，拷贝 / 上传都在后台进行：有原路径的（浏览器选的文件按名字找回来、
 * 粘贴或拖入的本机文件）后台拷一份到数据目录，拷不了就降级成引用原路径；剪贴板截图没有路径，
 * 仍走浏览器上传。发送时按状态挑：拷贝好的用副本，拷贝中或失败的用原路径，
 * 只有还没拿到路径的（查找中、上传中）才拦一下。
 */
import { attachChip, chipMarker } from './composer.ts'
import { t } from './i18n.ts'
import { MAX_ATTACHMENT_BYTES, type Attachment } from './schema.ts'

/** locating：按名字找回原路径；copying：后台拷贝；copied：已拷到数据目录；ref：引用原路径；
 * uploading：没有路径的附件在浏览器上传；ready：已经可以发送 */
export type ItemState = 'locating' | 'copying' | 'copied' | 'ref' | 'uploading' | 'ready'

/** 附件条目的最小形状：输入框里的状态机（web）和单测共用 */
export interface ItemLike {
  name: string
  mime: string
  size: number
  quote?: string
  /** 引入时的原路径；剪贴板截图没有 */
  source?: string
  done?: Attachment
  state: ItemState
  /**
   * 插件认领的附件（插件接口 6，WebPlugin.attachmentIntakes）：值是「插件:id」。例如视频插件认领视频，
   * Agent 收不了视频，发送时换成在插件弹窗里选好的帧图片（picks）。文件本身只引用原路径，不拷、不上传；
   * 还没选时不发（见 needPicks）
   */
  intake?: string
  picks?: Attachment[]
}

/** 卡片上显示的文件大小 */
export function formatSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 找回原路径后怎么放进输入框（用户 2026-12-05 定）：只有图片后台拷一份（CLI 要稳定读到、显示它），
 * 其它文件一律直接引用原路径，不再拷进数据目录；太大的图片（超过上传上限）也只引用
 */
export type AttachRoute = 'copy' | 'ref'
export const routeOf = (a: { name: string; mime: string; size: number }): AttachRoute =>
  attachChip(a) === 'image' && a.size <= MAX_ATTACHMENT_BYTES ? 'copy' : 'ref'

/**
 * 明显不是文本的扩展名：整份内容发不了，只发路径（PDF、压缩包、Office、音视频、UE 资源、可执行文件……）。
 * 服务端读的时候还会按内容再认一次（有 NUL 字节的当二进制）
 */
const BINARY_EXT =
  /\.(pdf|zip|7z|rar|gz|tgz|bz2|xz|tar|jar|exe|dll|so|dylib|lib|a|o|obj|pdb|bin|dat|class|pyc|wasm|doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp|mp3|wav|ogg|flac|aac|m4a|mp4|mov|avi|mkv|webm|wmv|flv|png|jpe?g|gif|webp|bmp|ico|tiff?|psd|tga|dds|exr|hdr|svgz|ttf|otf|woff2?|eot|uasset|umap|upk|pak|ucas|utoc|fbx|blend|max|ma|mb|3ds|glb|gltf|usd[az]?|abc|db|sqlite|mdb|iso|dmg|msi|apk|ipa)$/i

/** 这个文件看起来能整份当文字发：不是图片、不是引用卡片、扩展名和类型不像二进制 */
export function textLike(a: Pick<Attachment, 'name' | 'mime' | 'quote'>) {
  if (attachChip(a) !== 'file') return false
  const mime = a.mime ?? ''
  if (/^(audio|video|font)\//.test(mime) || /^application\/(pdf|zip|octet-stream)/.test(mime)) return false
  return !BINARY_EXT.test(a.name)
}

/**
 * 发给 Agent 时整份内容带上（content）还是只给路径让它自己读（path）：
 * 文本文件不超过设置里「整份发送」的大小就带上全文，更大的、二进制的、图片都只给路径。limit 为 0 表示一律只给路径
 */
export type SendMode = 'content' | 'path'
export const sendModeOf = (a: Pick<Attachment, 'name' | 'mime' | 'quote' | 'size'>, limit: number): SendMode =>
  limit > 0 && a.size <= limit && textLike(a) ? 'content' : 'path'

/** 设置里「整份发送」的大小（KB）换成字节 */
export const inlineBytes = (s: { inlineFileKB?: number } | null | undefined) => (s?.inlineFileKB ?? 64) * 1024

/** 状态文案：输入框卡片和发送拦截提示用的是这一套 */
export function itemStatus(state: ItemState) {
  switch (state) {
    case 'locating':
      return t('查找中')
    case 'copying':
      return t('拷贝中')
    case 'copied':
      return t('已拷贝')
    case 'ref':
      return t('引用路径')
    case 'uploading':
      return t('上传中')
    default:
      return ''
  }
}

/** 卡片上的路径：原路径优先，没有时用拷好的数据目录路径，最后退回文件名 */
export const itemPath = (x: Pick<ItemLike, 'source' | 'done' | 'name'>) => x.source ?? x.done?.path ?? x.name

/**
 * 卡片上的文字：路径 + 大小 + 状态（前面不加 @，用户嫌多余）；引用卡片显示原文摘要，不换。
 * intakeStatus：插件认领的附件由插件给状态（例如「3 帧」「点击选帧」），发出去的是插件选好的东西。
 * limit：设置里「整份发送」的字节数；给了就在引用路径的文件上写明发全文还是只发路径
 */
export function chipTextOf(x: ItemLike, intakeStatus?: string, limit?: number) {
  if (x.quote !== undefined || x.done?.quote !== undefined) return undefined
  if (x.intake && intakeStatus !== undefined)
    return { label: `${itemPath(x)} · ${formatSize(x.size)}`, status: intakeStatus }
  const settled = x.state === 'ref' || x.state === 'ready'
  const how =
    limit !== undefined && settled && attachChip(x) === 'file'
      ? sendModeOf(x, limit) === 'content'
        ? t('发全文')
        : t('只发路径')
      : ''
  return {
    label: `${itemPath(x)} · ${formatSize(x.size)}`,
    status: how || itemStatus(x.state),
  }
}

/** 插件认领了、还没选好要发什么的附件：发送前要先打开插件的弹窗选好 */
export const needPicks = (x: ItemLike) => !!x.intake && !x.picks?.length

/**
 * 发送时交给服务端的那份附件：已经拷好 / 传好的用它；拷贝中、拷失败的用原路径引用（ref，
 * 不再拷进对话目录）。还没有路径的（查找中、上传中）没有可发的，发送会被拦下。
 */
export function sendAttachmentOf(x: ItemLike): Attachment | undefined {
  if (x.done) return x.done
  // 引用卡片的原文还没传成文件：等它传完，服务端要按文件路径认回原文
  if (x.quote !== undefined) return undefined
  if (x.source) return { name: x.name, path: x.source, size: x.size, mime: x.mime, ref: true }
  return undefined
}

/** 这一项会不会拦住发送：只有「还没有可发的路径」的才会（插件认领的另看 needPicks） */
export const blocksSend = (x: ItemLike) => !x.intake && !sendAttachmentOf(x)

/** 这一批附件交给服务端的样子：插件认领的换成插件里选好的附件（视频换成帧图片） */
export const sendAttachments = (items: readonly ItemLike[]) =>
  items.flatMap((x) => {
    if (x.intake) return x.picks ?? []
    const a = sendAttachmentOf(x)
    return a ? [a] : []
  })

/**
 * 发送前的文字：插件认领的卡片原位换成插件里选好的附件卡片（视频换成那几帧的图片卡片），
 * 交给 Agent 时由 withAttachments 换成它们的路径。还没选的保持原样（发送前会先拦下来去选）
 */
export function withIntakePicks(text: string, items: readonly ItemLike[]) {
  let out = text
  for (const x of items) {
    if (!x.intake || !x.picks?.length) continue
    const marker = chipMarker('file', x.name)
    out = out.split(marker).join(x.picks.map((f) => chipMarker(attachChip(f), f.name)).join(' '))
  }
  return out
}
