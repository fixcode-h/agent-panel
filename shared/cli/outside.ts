/**
 * 面板还会在「面板外」（CLI 自己的目录、项目目录）写什么（ADR 0104）。
 * 原则是面板的内容只在启动 CLI 时带过去、不往外放；剩下的几种例外从 CLI 定义里算出来，不另外手写一份清单：
 * 定义里有对应字段才有这一条，改了定义这里跟着变。服务端的外写入口（server/cli/outside.ts）只放行这里算出来的种类，
 * 设置页照这份清单告诉用户「面板会动这个 Agent 的哪些地方」。
 */
import { inPanelDir } from '../accounts.ts'
import type { CliDefinition } from '../clis.ts'
import { t } from '../i18n.ts'
import { MOUNT_NAME } from '../mounts/pointer-schema.ts'

/**
 * 什么时候写：
 * run 面板每次启动这个 CLI 都写；api 用自定义 API 时写；login 切换、登录账号时写；
 * user 只有用户在面板里明确操作这个 CLI 自己的东西时写；cleanup 不新写，只清面板旧版本留下的
 */
export type OutsideWhen = 'run' | 'api' | 'login' | 'user' | 'cleanup'

export interface OutsideWrite {
  /** 种类的固定名字：外写入口按它放行、记账 */
  what: string
  when: OutsideWhen
  /** 会动到的文件或目录（定义里的原样写法，~ 和 ${变量:-默认} 没展开；不以 ~ / $ 开头的是相对项目目录） */
  files: string[]
}

const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))]

export function outsideWrites(def: CliDefinition): OutsideWrite[] {
  const out: OutsideWrite[] = []
  const add = (what: string, when: OutsideWhen, files: (string | undefined)[]) => {
    const list = uniq(files)
    if (list.length) out.push({ what, when, files: list })
  }
  // 面板的 MCP 服务：CLI 没有按参数带的办法时，执行期间写进项目里的配置文件，执行完还原
  add(
    'project-mcp',
    'run',
    Object.keys(def.mcp?.files ?? {}).filter((f) => !f.includes('{dir}')),
  )
  const api = def.auth?.api
  if (api) {
    // 自定义 API：CLI 只认配置文件的那部分（地址、模型列表），密钥不写；没有 edits 的 CLI 全走参数和环境变量
    add(
      'api-config',
      api.edits.some((e) => !inPanelDir(e.file)) ? 'api' : 'cleanup',
      // 写在面板自己目录里的（{panelDir}）不算外写；旧版本留在 CLI 配置里的那份（legacy）升级时清一次
      [...api.edits, ...api.configCleanup, ...api.accountEdits]
        .map((e) => e.file)
        .concat(api.legacy ? [api.legacy.file, api.legacy.effortFile] : [])
        .filter((f) => f && !inPanelDir(f)),
    )
  }
  const auth = def.auth
  if (auth)
    add('account', 'login', [
      ...auth.files.map((f) => `${auth.home}/${f}`),
      ...auth.fields.map((f) => f.file),
      ...auth.loginEdits.map((e) => e.file),
    ])
  add('mcp-store', def.mcpStore?.inject ? 'cleanup' : 'user', [def.mcpStore?.file])
  add(
    'cli-settings',
    'user',
    (def.configSettings ?? []).map((s) => s.file),
  )
  add('cli-packages', 'user', [def.packages?.file])
  add('skill-install', 'user', [def.skills?.install ?? def.skills?.user[0]])
  add('library', 'user', [...(def.skills?.user ?? []), ...(def.commands?.user ?? [])])
  // 「挂载到 Agent」（ADR 0108、0113）：用户点了才写，只写指向，卸下照账全撤。能挂技能和工具的 CLI 写的几处合成一种；
  // 只能写一段文字指路的只动全局说明。旧版本部署进全局说明的整份，两边都照旧只清
  const mount = def.mount
  if (mount)
    add('mount', 'user', [
      def.globalDoc,
      ...mount.pointers.flatMap((p) =>
        p.kind === 'plugin-market'
          ? [p.settings, ...p.known.map((k) => k.file)]
          : p.kind === 'skills-link'
            ? [`${p.dir}/${MOUNT_NAME}`]
            : p.kind === 'hook-tables'
              ? [p.file]
              : [def.mcpStore?.file],
      ),
    ])
  add('global-doc', mount ? 'cleanup' : 'user', [def.globalDoc])
  add('hook-trust', 'cleanup', [def.hooks?.trustArgs?.cleanup?.file])
  return out
}

/** 这个 CLI 有没有这一种外写（外写入口用） */
export const allowsOutside = (def: CliDefinition, what: string) => outsideWrites(def).some((w) => w.what === what)

/** 设置页上每一种怎么说 */
export function outsideLabel(w: OutsideWrite): { title: string; desc: string } {
  switch (w.what) {
    case 'project-mcp':
      return {
        title: t('面板的工具服务'),
        desc: t('这个 Agent 只认项目里的配置文件：执行期间写进去，执行完还原'),
      }
    case 'api-config':
      return w.when === 'api'
        ? {
            title: t('自定义 API'),
            desc: t('这个 Agent 只认配置文件里的接口地址和模型：用自定义 API 时写进去，密钥不写，只写环境变量的名字'),
          }
        : { title: t('自定义 API'), desc: t('不新写：只清面板旧版本写进去的接口地址和密钥') }
    case 'account':
      return { title: t('账号'), desc: t('在面板里登录、切换账号时换它的登录凭据') }
    case 'mcp-store':
      return w.when === 'cleanup'
        ? {
            title: t('MCP 工具库'),
            desc: t('只在你把插件的工具、一起用的工具接给它或撤掉，或者挂载接手那一条时改那一条，别的条目不动'),
          }
        : { title: t('MCP 工具库'), desc: t('你在「MCP」里把工具开给这个 Agent 时写进它的配置') }
    case 'cli-settings':
      return { title: t('它自己的设置'), desc: t('你在这一页改它自己的设置项时写') }
    case 'cli-packages':
      return { title: t('它自己的插件'), desc: t('你在面板里装、卸、开关它的插件时写') }
    case 'skill-install':
      return { title: t('安装到 Agent'), desc: t('你在技能详情里点「安装到 Agent」时复制一份过去，之后归你') }
    case 'library':
      return {
        title: t('它自己的技能和命令'),
        desc: t('面板只看不改；你点「移到面板」时把那一份挪进回收站'),
      }
    case 'mount':
      return {
        title: t('挂载到 Agent'),
        desc: t(
          '你在「挂载到 Agent」里挂载时写几处指向（约定、技能、工具都指到面板目录里的），卸下时全部撤掉，你自己写的内容一个字不动',
        ),
      }
    case 'global-doc':
      return w.when === 'cleanup'
        ? { title: t('全局说明'), desc: t('不新写：只清面板旧版本部署进去、没改过的整份') }
        : {
            title: t('全局说明'),
            desc: t(
              '你在「挂载到 Agent」里挂载时写一段指引（只有面板目录的路径），卸下时删掉；面板旧版本部署进去、没改过的整份会清掉',
            ),
          }
    case 'hook-trust':
      return { title: t('钩子信任'), desc: t('不新写：只清面板旧版本写进去的信任条目，现在随启动参数带') }
    default:
      return { title: w.what, desc: '' }
  }
}

export const OUTSIDE_WHEN_LABEL: Record<OutsideWhen, () => string> = {
  run: () => t('每次执行'),
  api: () => t('用自定义 API 时'),
  login: () => t('登录、切换账号时'),
  user: () => t('你操作时'),
  cleanup: () => t('只清理'),
}
