import { TOOL_COMMAND_PREFIX, toolCommandPrompt } from '../shared/custom-tools/text.ts'
import { existsSync } from 'node:fs'
import { createMemo } from './memo/index.ts'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { CliSkill, SlashCommand } from '../shared/schema.ts'
import { expandHome, listSkills } from './cli/extras.ts'
import { getCli } from '../shared/clis.ts'
import { builtinPrompt, fillCommand } from '../shared/commands.ts'
import { t } from '../shared/i18n.ts'
import { DATA_DIR } from './store.ts'
import type { TrustChoice } from '../shared/cli/trust.ts'
import { queryCliCommands } from './cli/commands.ts'
import { pluginCommands, pluginSkillCommands } from './plugins/contrib.ts'
import { coreSkillCommands } from './skills/slash-skills.ts'
import { PANEL_FILE, withPanelPart } from '../shared/skills/panel-part.ts'
import { resolveSkills } from '../shared/skill-guide.ts'

/**
 * 输入框里的「/」命令：列出 CLI 自己带的命令和 Skill、「所有 Agent」共用的命令，发出去之前按 CLI 展开。
 * 会话里认识「/命令」的 CLI（定义里 slash 为 true，例如 Claude Code）自己的命令原样发过去；其他的由面板
 * 把命令文件的内容、Skill 的说明展开成普通的要求再发。命令和 Skill 的目录写在 CLI 的定义里。
 * 「所有 Agent」的命令和内置命令（shared/commands.ts）对哪个 CLI 都由面板展开，所以每个 Agent 都能用。
 */

interface Found extends SlashCommand {
  path: string
  /** 「所有 Agent」共用的命令（数据目录的 commands/，md 格式） */
  panel?: boolean
  /** 只有 CLI 自己能执行的命令（插件命令，见 server/cli/commands.ts）：原样交给它 */
  native?: boolean
}

/** 「所有 Agent」共用的命令放在数据目录里，不属于哪个 CLI */
export const panelCommandDir = () => path.join(DATA_DIR, 'commands')

/** front matter 里的一个字段 */
const field = (fm: string, k: string) =>
  fm
    .match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '') ?? ''

const splitFrontMatter = (text: string) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  return { fm: m?.[1] ?? '', body: m ? text.slice(m[0].length) : text }
}

/** TOML 里的一个字符串字段（命令文件只用到 description、prompt 两个） */
function tomlString(text: string, key: string) {
  const unescape = (v: string) => v.replace(/\\(["\\nt])/g, (_, c: string) => ({ n: '\n', t: '\t' })[c] ?? c)
  const multi = new RegExp(`^${key}\\s*=\\s*("""|''')\\r?\\n?([\\s\\S]*?)\\1`, 'm').exec(text)
  if (multi) return multi[1] === '"""' ? unescape(multi[2]) : multi[2]
  const basic = new RegExp(`^${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'm').exec(text)
  if (basic) return unescape(basic[1])
  return new RegExp(`^${key}\\s*=\\s*'([^']*)'`, 'm').exec(text)?.[1] ?? ''
}

/** 命令文件的说明、参数提示和正文 */
export async function readCommand(file: string, format: 'md' | 'toml') {
  const text = await readFile(file, 'utf8').catch(() => '')
  if (format === 'toml') {
    const body = tomlString(text, 'prompt')
    return { description: tomlString(text, 'description'), hint: '', body }
  }
  const { fm, body } = splitFrontMatter(text)
  return { description: field(fm, 'description'), hint: field(fm, 'argument-hint'), body }
}

/** 一个目录下的命令文件；子目录里的叫「子目录:名字」（和 Claude Code 一样） */
export async function scanCommands(
  dir: string,
  source: string,
  format: 'md' | 'toml',
  prefix = '',
  depth = 0,
): Promise<Found[]> {
  if (!existsSync(dir) || depth > 3) return []
  const ext = `.${format}`
  const out: Found[] = []
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) out.push(...(await scanCommands(p, source, format, `${prefix}${d.name}:`, depth + 1)))
    else if (d.name.endsWith(ext)) {
      const c = await readCommand(p, format)
      out.push({
        name: prefix + d.name.slice(0, -ext.length),
        description:
          c.description ||
          c.body
            .trim()
            .split('\n')[0]
            ?.replace(/^#+\s*/, '')
            .slice(0, 120) ||
          '',
        kind: 'command',
        source,
        hint: c.hint || undefined,
        path: p,
      })
    }
  }
  return out
}

/** 定义里写的命令目录：用户级的和项目里的 */
async function rawCommands(cli: string, cwd: string): Promise<Found[]> {
  const def = getCli(cli)
  if (!def) return []
  const { user, repo, format, prefix } = def.commands
  const lists = await Promise.all([
    ...user.map((d) => scanCommands(expandHome(d), d, format)),
    ...(cwd ? repo.map((d) => scanCommands(path.join(cwd, d), `./${d}`, format)) : []),
  ])
  return lists.flat().map((c) => ({ ...c, name: prefix + c.name }))
}

// Codex 列 Skill 要起一次 app-server：短时间内的重复查询用缓存（面板派生缓存，ADR 0074）
const found = createMemo<{ cli: string; cwd: string; trust?: TrustChoice }, Found[]>({
  name: 'slash.commands',
  label: () => t('「/」菜单里的命令和 Skill'),
  keyOf: (k) => `${k.cli}\n${k.cwd}\n${k.trust ?? ''}`,
  load: (k) => collect(k.cli, k.cwd, k.trust),
  ttlMs: 30_000,
})

const all = (cli: string, cwd: string, trust?: TrustChoice) => found.get({ cli, cwd, trust })

async function collect(cli: string, cwd: string, trust?: TrustChoice): Promise<Found[]> {
  const skills: CliSkill[] = await listSkills(cli, cwd).catch(() => [])
  const cmds = await rawCommands(cli, cwd)
  // 插件里的命令、模板和 Skill 只能问 CLI（Pi 的 get_commands）；问不到就只用扫到的
  const queried = await queryCliCommands(cli, cwd, trust).catch(() => [])
  const seen = new Set(cmds.map((c) => c.name))
  // 共用的命令排在 CLI 自己的后面：同名时以 CLI 自己的为准
  const panel = [
    ...(await scanCommands(panelCommandDir(), t('所有 Agent'), 'md')),
    // 开着的插件带的命令（插件接口 3）：和共用命令一样由面板展开，排在共用命令后面，同名让给前面的
    ...pluginCommands(),
    // 开着的插件带的技能：插件技能不一定装进了 CLI 读的目录，CLI 列不出来，由面板列、面板展开
    ...(await pluginSkillCommands()),
    // 面板自带的技能（ADR 0083）：装在面板数据目录，CLI 读不到，同样由面板列、面板展开
    ...(await coreSkillCommands()),
  ].filter((c) => !seen.has(c.name) && seen.add(c.name))
  return [
    ...cmds,
    ...panel.map((c) => ({ ...c, panel: true })),
    ...skills
      .filter((s) => s.enabled && !seen.has(s.name) && seen.add(s.name))
      .map((s): Found => ({
        name: s.name,
        description: s.description,
        kind: 'skill',
        source: s.source || s.scope,
        path: s.path,
      })),
    // 同名的以扫到的为准：扫到的面板自己展开，问出来的只补插件里的
    ...queried.filter((c) => !seen.has(c.name) && seen.add(c.name)),
  ]
}

/** 共用命令改过之后，「/」菜单和展开马上用新的 */
export const clearSlashCache = () => found.invalidate()

/** 页面列「/」菜单用：不带本机路径 */
export async function listCommands(cli: string, cwd: string, trust?: TrustChoice): Promise<SlashCommand[]> {
  return (await all(cli, cwd, trust)).map(({ path: _p, panel: _x, native: _n, ...c }) => c)
}

/** 按对话不同写法不一样的内置命令（/review 看能不能派子任务），由调用方展开；返回空就用通用的那份 */
type BuiltinOf = (name: string, args: string) => string | undefined

/**
 * 「/名字」对上的是哪一条：有叫这个的就是它（用户自己有同名技能时以他那份为准）；
 * 没有、又是下线了的技能名时，是接替它的那个技能（用户记住的是旧名字）
 */
function pick(list: Found[], name: string) {
  const [heir] = resolveSkills([name])
  return list.find((x) => x.name === name) ?? list.find((x) => x.kind === 'skill' && !x.native && x.name === heir)
}

/**
 * 发给 CLI 之前展开「/命令 参数」。native：CLI 自己认识这些命令（Claude Code、而且是会话开头的原样文字）。
 * 顺序：CLI 自己的命令和 Skill →「所有 Agent」的命令 → 面板的内置命令；都不是的「/xxx」原样发出，当普通文字。
 */
export async function expandSlash(
  text: string,
  cli: string,
  cwd: string,
  native: boolean,
  trust?: TrustChoice,
  builtin?: BuiltinOf,
): Promise<string> {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return text
  const [, name, rest = ''] = m
  const args = rest.trim()
  if (native && getCli(cli)?.nativeCommands?.includes(name)) return text
  const c = pick(await all(cli, cwd, trust).catch(() => []), name)
  // 「/」菜单里的自建工具（ADR 0082）：不是 CLI 的命令，展开成让 Agent 用 custom_tool 跑它
  if (!c && name.startsWith(TOOL_COMMAND_PREFIX)) return toolCommandPrompt(name.slice(TOOL_COMMAND_PREFIX.length), args)
  if (!c) return builtin?.(name, args) || builtinPrompt(name, args) || text
  // CLI 自己认得的原样交给它；换成了接替者的它不认得旧名字，照样展开
  if (c.native || (native && !c.panel && c.name === name)) return text
  if (c.kind === 'skill') {
    // 说明直接放进要求里：Skill 多在工作目录外，CLI 不一定有权限去读；目录也告诉它，里面的脚本、参考文件需要时再读
    // 面板补充（同目录的 panel.md）接在正文前面：这里展开的要求只给面板里的对话
    const panel = await readFile(path.join(path.dirname(c.path), PANEL_FILE), 'utf8').catch(() => undefined)
    const { body } = splitFrontMatter(withPanelPart(await readFile(c.path, 'utf8').catch(() => ''), panel))
    return [
      `${c.name === name ? '' : `「${name}」已经并进「${c.name}」。`}请按 Skill「${c.name}」的说明完成${args ? '下面的要求' : '它描述的工作'}。`,
      `## Skill「${c.name}」（目录 ${path.dirname(c.path)}）\n${body.trim() || c.description}`,
      ...(args ? [`## 要求\n${args}`] : []),
    ].join('\n\n')
  }
  const format = c.panel ? 'md' : (getCli(cli)?.commands.format ?? 'md')
  const { body } = await readCommand(c.path, format)
  if (!body.trim()) return text
  return fillCommand(body, args)
}

/**
 * 对话里打的「/命令」交给 CLI 前的样子（runner 用）：Claude Code 新会话开头原样认得，其他展开成普通要求。
 * 对话提示把用户原话放在「## 用户这次的消息」下面，所以按原话找到那一行换成展开后的要求。
 * 插件命令（native）只有 CLI 自己认，而且要整句就是这条命令：raw 给出原话，runner 这一轮只发它。
 * name 是实际对上的那条：打的是下线了的技能名、展开的是接替它的那个时，和用户打的不一样
 */
export async function slashInput(
  input: string,
  prompt: string,
  o: { cli: string; cwd: string; native: boolean; trust?: TrustChoice; bug?: string; builtin?: BuiltinOf },
): Promise<{ input: string; raw?: string; name?: string }> {
  if (!prompt.trim().startsWith('/')) return { input }
  const name = /^\/([^\s/]+)/.exec(prompt.trim())?.[1] ?? ''
  const hit = pick(await all(o.cli, o.cwd, o.trust).catch(() => []), name)
  if (!o.bug && hit?.native) return { input, raw: prompt.trim(), name }
  const expanded = o.bug ?? (await expandSlash(prompt, o.cli, o.cwd, o.native, o.trust, o.builtin))
  return { input: placeExpanded(input, prompt, expanded) ?? input, name: hit?.name ?? name }
}

/** 把对话提示里用户的原话换成展开后的要求；没展开、或提示里没有这句原话时返回空 */
function placeExpanded(input: string, prompt: string, expanded: string): string | undefined {
  const head = '## 用户这次的消息\n'
  const at = input.indexOf(head + prompt)
  if (at < 0 || expanded === prompt) return undefined
  return `${input.slice(0, at + head.length)}${expanded}${input.slice(at + head.length + prompt.length)}`
}

/**
 * 页面开着时 CLI 回复完不退出、等着下一句：这句是「/命令」时交给它什么。
 * 面板的内置命令、「所有 Agent」的命令、自建工具 CLI 都不认识，和新开一轮一样展开（以前原样交过去，Claude Code 只回一句没有这个命令）；
 * CLI 自己认得的照旧原样交：要整句就是那条命令它才认。next 按对话现在的状态拼这一句的提示
 */
export async function nextSlash(
  text: string,
  o: { cli: string; cwd: string; native: boolean; trust?: TrustChoice; builtin?: BuiltinOf },
  next: (text: string) => Promise<string>,
): Promise<string> {
  const expanded = await expandSlash(text, o.cli, o.cwd, o.native, o.trust, o.builtin)
  if (expanded === text) return text
  return placeExpanded(await next(text), text, expanded) ?? expanded
}
