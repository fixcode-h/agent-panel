/**
 * JetBrains IDE 自带的 MCP 服务怎么调：参数规矩（ideMcpLines，第一次调它时由情境规则给）和提示词里常驻的那一行（ideMcpPointer）。
 * 找代码走哪家的工具不在这里：那是面板 find 的事（ADR 0081），提示词不列各家工具
 */
import { hasParam, type ParamBrief } from './tool-params.ts'

/**
 * 项目接的 JetBrains IDE MCP 服务；router：工具列表里有 execute_tool（IDE 开了「仅路由器」，别的工具要经它转调）；
 * params：缓存里每个工具的参数表（server/mcp-catalog/external-titles.ts 探测时存下），还没问过这个服务时没有
 */
export interface IdeMcpServer {
  server: string
  router?: boolean
  params?: Record<string, ParamBrief[]>
  /** 面板按当前项目挑出的 IDE 项目路径（IDE 报过「定不了项目」后记下的，server/mcp-catalog/ide-project.ts）；没挑过时没有 */
  projectPath?: string
}

/** 提示词里点名的工具最多几个：只为说清「谁有 projectPath、谁用 project」，不是把工具表抄一遍 */
const NAME_MAX = 4
const names = (xs: string[]) =>
  xs
    .slice(0, NAME_MAX)
    .map((x) => `\`${x}\``)
    .join('、') + (xs.length > NAME_MAX ? ` 等 ${xs.length} 个` : '')

/**
 * JetBrains IDE 服务的调用规矩，接在「搜索」一节第一步后面。
 * 为什么要写：用户 2026-11-20 报 Agent 调 IDE 里的 lua_code 连着失败——
 * 一是 projectPath 填了工作目录（P4 工作区根），IDE 打开的是它下面的 Project 子目录，IDE 只认项目目录之内的路径，整轮都报
 * 「doesn't correspond to any open project」，Agent 换个查询词原样再调；
 * 二是经 execute_tool 转调时把命令写成 `lua_code action=search`，IDE 只认 `--参数名 值`。
 * 2026-11-21 又报：Agent 照「projectPath」那条给 lua_code 也传了 projectPath，被当成未知参数拒绝——
 * projectPath 是 IDE 自带工具的参数，插件工具用的是 project（项目名）。
 * 所以参数名不再手写（A2）：哪些工具有 projectPath、哪些用 project、转调的例子，都按缓存里服务自己报的参数表生成；
 * 还没问过这个服务（没有参数表）时只写「照工具自己的参数表传」，不点名任何参数
 */
export function ideMcpLines(servers: IdeMcpServer[] | undefined): string[] {
  if (!servers?.length) return []
  const all = servers.map((s) => `\`${s.server}\``).join('、')
  const tables = servers.flatMap((s) => Object.entries(s.params ?? {}))
  const withPath = tables.filter(([, p]) => hasParam(p, 'projectPath')).map(([n]) => n)
  const withProject = tables.filter(([, p]) => !hasParam(p, 'projectPath') && hasParam(p, 'project')).map(([n]) => n)
  const lines = [
    `   ${all} 是 JetBrains IDE 自带的 MCP 服务，调它的工具时：`,
    '   - 参数照这个工具自己的参数表传（只看得到名字的先加载它的说明），不要把一个工具的参数照搬到另一个工具上。报「未知参数」时照报错列出的可用参数改，不要换个值再试。',
  ]
  // projectPath 是 IDE 自己的参数：它在调任何工具（插件的 lua_code 也一样）之前先按它定项目，开着多个项目时不传就直接报
  // 「Unable to determine the target project」，工具跑不到（2026-11-23）。所以不再写「只有参数表里列了它的才传」
  const known = servers.filter((s) => s.projectPath)
  if (known.length)
    lines.push(
      `   - 调${known.map((s) => ` \`${s.server}\` 的工具都带 \`projectPath\`=\`${s.projectPath}\``).join('；')}（面板按当前项目对上的 IDE 项目，插件工具也带）。个别插件工具报「未知参数 projectPath」时，那个工具去掉它。`,
    )
  else if (withPath.length)
    lines.push(
      `   - IDE 开着多个项目时，它在调任何工具（${names(withPath)} 这类自带工具和插件工具都一样）之前要靠 \`projectPath\` 定项目，没传会报 \`Unable to determine the target project\`。传的必须是 IDE 里打开的项目目录或它里面的路径：IDE 打开的常常是工作目录下的子目录，工作目录本身对不上，没把握就先不传；报了这个错时面板会按当前项目挑出该传的路径，照它重调；挑不出来就把报错里 \`Currently open projects\` 的路径列成编号列表问用户。同一个失败过的路径不要再用。${withProject.length ? `${names(withProject)} 另有 \`project\`（项目名），一般不用传。` : ''}`,
    )
  const routers = servers.filter((s) => s.router)
  if (routers.length)
    lines.push(
      `   - ${routers.map((s) => `\`${s.server}\``).join('、')} 开了「仅路由器」：列表里看不到的工具经 \`execute_tool\` 转调，\`command\` 写成「工具名 --参数名 值」${routerExample(routers)}；值有空格加引号，数组和对象传 JSON。不要写成 \`参数名=值\` 这种 key=value。`,
    )
  lines.push('   - 报参数格式错、找不到项目这类错时先照报错改参数，不要原样或只换查询词重试。')
  return lines
}

/**
 * 「搜索」一节里常驻的只剩一行：服务是哪个、规矩由面板在第一次调它时给（情境规则 ide-mcp-rules，
 * shared/hooks/situational.ts；ADR 0071）。完整的几条规矩只有用 IDE 服务的轮次才用得上，不再每轮都发
 */
export function ideMcpPointer(servers: IdeMcpServer[] | undefined): string[] {
  if (!servers?.length) return []
  // 挑出过 IDE 项目路径的常驻写出来：每轮第一次调就带上，不再先失败一次
  const paths = servers
    .filter((s) => s.projectPath)
    .map((s) => `调 \`${s.server}\` 的工具都带 \`projectPath\`=\`${s.projectPath}\`；`)
    .join('')
  return [
    `   ${servers.map((s) => `\`${s.server}\``).join('、')} 是 JetBrains IDE 自带的 MCP 服务：${paths}参数照每个工具自己的参数表传，第一次调它时面板会补上调用规矩（项目路径、转调写法）；报参数错时照报错和面板给的参数表改，不要原样或只换查询词重试。`,
  ]
}

/** 转调的例子从参数表里挑：第一个带枚举的必填参数的工具（lua_code 的 action），没有参数表就不举例 */
function routerExample(routers: IdeMcpServer[]): string {
  for (const s of routers)
    for (const [tool, params] of Object.entries(s.params ?? {})) {
      if (tool === 'execute_tool') continue
      const p = params.find((x) => x.required && x.type.includes(' | '))
      if (p) return `，例如 \`${tool} --${p.name} ${p.type.split(' | ')[0]}\``
    }
  return ''
}
