import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { p4Runner, type P4Run } from '../p4-split.ts'
import { detectVcs } from '../vcs/detect.ts'
import { fileKey, p4Open, p4WritePlan } from '../vcs/p4-plan.ts'
import { vcsDown } from '../vcs/run.ts'
import { editTargets } from './guards-edit.ts'
import { goneNote, mayGo, recordGone, type MayGo } from './p4-gone.ts'
import { p4ConflictLines, p4Reshuffles, shellWrites } from './shell-write-targets.ts'
import { taskMap } from '../runtime/task-state.ts'
import { keptTurnId } from '../turn/keep/ledger.ts'
import { saveBaseline } from '../vcs/baseline.ts'

/**
 * P4 项目里改文件前自动签出（内置钩子 p4-auto-open）：改已有文件前 p4 edit 进 default changelist，
 * 新建的文件写完后 p4 add 进 default changelist。
 * 以前只写在提示词里（「修改前先 p4 edit / add」），模型常常直接改：P4 工作区文件是只读的话 CLI 改不动，
 * 文件可写（allwrite 的 client、手动去掉过只读）时就悄悄改了，改动不在任何 changelist 里，提交时漏掉（用户 2026-11-23 报）。
 * 签出规则在 server/vcs/p4-plan.ts（UE 保存资源、表格保存用同一份）。必须照做的规则交给面板执行（docs/lessons/plan.md）：已经在当前 client 某个 pending 里的文件不动，留在原 changelist。
 * 标了删除还没提交、又写出来的文件改记成对它的改动（p4Open 里做），并告诉模型：不管的话提交时新内容会丢（2026-12-23）。
 * 删掉、改名的写完后登记成 p4 delete / p4 move（./p4-gone.ts）。
 * 不管远端有没有更新、不 sync（用户 2026-11-23 定）；只有二进制资源（没法合并）本地版本落后时拦一次，让 Agent 先问用户要不要只更新这个文件
 */
export interface P4AutoOpen {
  /** 工具前：签出要改的已有文件。deny 是拦下的原因（落后的二进制资源），context 是要补给模型的一句话 */
  before: (facts: HookFacts) => Promise<{ deny?: string; context?: string }>
  /** 工具后：工具前还不在库里的文件现在写出来了，p4 add；删掉、改名的登记进去 */
  after: (facts: HookFacts) => Promise<string>
  /**
   * 工具前刚问过的这个文件，在面板动它之前在 P4 里是什么样（每轮留底撤销时照着还原，server/turn/keep/）：
   * edit 是刚替它签出的，add 是不在库里、写完要加进去的，open 是本来就打开着。只回一次，之后再问都是 open。
   * 命令删掉、改名的工具后才问得到
   */
  was: (abs: string) => 'edit' | 'add' | 'open' | undefined
  /** 登记删除、改名之前它打开在哪个编号的 changelist 里；default、没打开着的是 undefined */
  change: (abs: string) => string | undefined
}

/** 一条命令盖掉的文件最多替它签出这么多个：再多就是在拷整个目录，参数也会超过 Windows 一条命令的长度 */
const OVER_MAX = 50

/**
 * 「已经打开着」记多久。面板外的会话按 Esc 打断时没有结束事件，记着的东西没人清：这中间用户在 P4V 里提交了、文件又一直可写（allwrite），
 * 光看只读认不出来，一直当它开着就漏签出。过一会儿再问一次，代价是一条 fstat
 */
const OPENED_MS = 5 * 60_000

// 运行时（task-state 登记，对话删掉时跟着清）：每个对话问过「要不要先更新」的资源，同一个文件只拦一次；重启后最多再问一次
const asked = taskMap<Set<string>>('hooks.p4-open 问过要不要更新的资源')

// 运行时（task-state 登记，对话删掉时跟着清）：替每个对话登记过删除、改名的老位置（键是 fileKey）。后来命令又在那里写出文件的要改记成改动，
// 不然提交时库里的文件照样被删、新内容只留在本机；重启后只剩改文件工具写的认得出（写之前会问 P4）
const goneBy = taskMap<Map<string, string>>('hooks.p4-open 登记过删除的文件')

/**
 * 对话执行目录里的一份（钩子分发用）：服务器刚超时过就不让每次改文件都等满（server/vcs/stall.ts）。
 * timeoutMs 是一条 p4 最多等多久：外面有总限时的要比它短，不然等不到「连不上」这句、也触发不了熔断，每次都白等满
 */
export async function p4AutoOpenIn(cwd: string, taskId: string, baseline: boolean, timeoutMs?: number) {
  return p4AutoOpen(cwd, p4Runner(cwd, { auto: (await detectVcs(cwd)).root, timeoutMs }), taskId, baseline)
}

/**
 * cwd 是项目根：只管它里面的文件，相对路径也从它算；在子目录里跑的另给 facts.cwd（面板外的会话，ADR 0115）。
 * baseline：改不在库里的已有文件前先留底（内置钩子 baseline-outside-vcs 开着时，server/vcs/baseline.ts）
 */
export function p4AutoOpen(cwd: string, run: P4Run, taskId = '', baseline = false): P4AutoOpen {
  const key = fileKey
  const rel = (f: string) => path.relative(cwd, f).replace(/\\/g, '/')
  // 这一轮里已经确认打开过的文件和确认的时间：再改同一个文件不再问 P4
  const openedAt = new Map<string, number>()
  const nowOpen = (f: string) => void openedAt.set(key(f), Date.now())
  let turn = keptTurnId(taskId)
  /**
   * 还开着：换了一轮、隔得久了、文件又成了只读的都要重新问。对话页开着时几轮共用一个 CLI 进程（钩子也是同一份），
   * 中间用户撤销了改动、在 P4V 里提交或还原过的话签出已经收回，还当它开着就会写不进去
   */
  const stillOpen = (f: string) => {
    if (Date.now() - (openedAt.get(key(f)) ?? 0) > OPENED_MS) return false
    const st = statSync(f, { throwIfNoEntry: false })
    return !st || !!(st.mode & 0o200)
  }
  // 工具前还不在库里（新文件、库里已删除、没进过库）的文件：工具后存在了就 add
  const toAdd = new Map<string, string>()
  // 其中在 P4 里标着删除的：add 时会改记成改动，要告诉模型
  const dropped = new Set<string>()
  const states = new Map<string, 'edit' | 'add' | 'open'>()
  const changes = new Map<string, string>()
  // 每次调用可能删掉、改名的文件：工具前记下，工具后看磁盘
  const going = new Map<string, MayGo>()

  /** 在项目目录里的；项目外的（项目外文档根、系统临时目录）和项目的 .tmp/ 不管 */
  const inProject = (abs: string) => {
    const r = path.relative(path.resolve(cwd), abs)
    return !!r && !r.startsWith('..') && !path.isAbsolute(r) && !/^\.tmp([\\/]|$)/.test(r)
  }

  /** 这次点名要改的文件（绝对路径）；own 是其中 Agent 自己 p4 edit 的（键） */
  const targets = (facts: HookFacts) => {
    const start = facts.cwd ?? cwd
    const { files, own } =
      facts.tool?.kind === 'shell'
        ? shellWrites(String(facts.tool.input.command ?? ''), start)
        : { files: editTargets(facts).map((p) => path.resolve(start, p)), own: [] }
    return { all: [...new Set([...own, ...files])].filter(inProject), own: new Set(own.map(key)) }
  }

  const before = async (facts: HookFacts): Promise<{ deny?: string; context?: string }> => {
    if (turn !== keptTurnId(taskId)) {
      turn = keptTurnId(taskId)
      openedAt.clear()
      changes.clear()
    }
    const { all, own } = targets(facts)
    const may = await mayGo(cwd, facts, all)
    if (may) going.set(facts.tool?.id ?? '', may)
    const byName = [...all, ...(may?.edited ?? [])]
    const named = new Set(byName.map(key))
    const over = (may?.over ?? []).filter((f) => !named.has(key(f)))
    if (over.length > OVER_MAX)
      return {
        context: `【面板】这条命令会盖掉项目里 ${over.length} 个文件，太多了没有自动签出：在 P4 里的先自己 p4 edit 进 default changelist，不然提交时会漏掉。`,
      }
    const files = [...new Set([...byName, ...over])].filter((f) => inProject(f) && !stillOpen(f) && !toAdd.has(key(f)))
    if (!files.length) return {}
    const plan = await p4WritePlan(run, files)
    if (plan.error)
      return {
        context: vcsDown(plan.error)
          ? `【面板】P4 服务器现在连不上（${said('fstat', plan.error)}），这次没签出：${files.map(rel).join('、')}。文件可写就照常改，不要反复自己跑 p4 去等；恢复以后再把没签出的 p4 edit / add 进 default changelist，并告诉用户。`
          : `【面板】P4 自动签出没成功（${said('fstat', plan.error)}）：先自己 p4 edit / add 要改的文件进 default changelist，失败原因原样告诉用户。`,
      }
    // 只是被命令盖掉的：不在库里的就不管（日志、生成物），点了名要改的才替它加进去
    plan.add = plan.add.filter((f) => named.has(key(f)))
    for (const f of plan.dropped ?? []) dropped.add(key(f))
    for (const f of plan.opened) nowOpen(f)
    for (const f of plan.add) toAdd.set(key(f), f)
    for (const f of [...plan.opened, ...(plan.dropped ?? [])]) states.set(key(f), 'open')
    for (const f of plan.add) if (!dropped.has(key(f))) states.set(key(f), 'add')
    // 不在库里但已经存在的文件（没进过 P4 的文档、配置）：没有 have 版本可比，改前留底给评审出差异
    const loose = baseline ? plan.add.filter((f) => existsSync(f)) : []
    if (loose.length) await saveBaseline(taskId, loose).catch(() => {})
    const mine = asked.get(taskId) ?? new Set<string>()
    // 代码文件不看远端、直接签出；没法合并的资源本地落后时先问一次（改完再更新只能二选一丢掉一边）
    const stale = plan.stale.filter((s) => !mine.has(key(s.file)))
    if (stale.length) {
      for (const f of plan.edit) mine.add(key(f))
      asked.set(taskId, mine)
      const list = stale.map((s) => `${rel(s.file)}（${staleWhy(s)}）`)
      return {
        deny: `【面板】这些是没法合并的资源文件，本地不是最新或别人也打开着：${list.join('、')}。先不要改（命令行里用 python 等改也一样）：问用户是先更新再改（只 p4 sync 这几个文件，不同步别的）、等别人提交，还是不管直接改（之后提交会和别人的版本冲突，只能二选一）。用户回答后再改，面板不再拦这几个文件。`,
      }
    }
    // Agent 自己 p4 edit 的由它签：抢在前面签进 default 的话，它的 `p4 edit -c 编号` 就会报 can't change from default change。
    // 标着删除的它签不出来，照样替它改记
    const theirs = plan.edit.filter((f) => own.has(key(f)) && !dropped.has(key(f)))
    for (const f of theirs) states.set(key(f), 'edit')
    plan.edit = plan.edit.filter((f) => !theirs.includes(f))
    if (!plan.edit.length) return {}
    const bad = await p4Open(run, 'edit', plan.edit)
    if (bad)
      return {
        context: `【面板】P4 自动签出失败（${said('edit', bad)}）：被别人独占锁住或没权限时不要强改，把这个文件记成阻塞并告诉用户；其他原因先自己 p4 edit 再改。`,
      }
    for (const f of plan.edit) nowOpen(f)
    const back = plan.edit.filter((f) => dropped.delete(key(f)))
    for (const f of plan.edit) states.set(key(f), back.includes(f) ? 'open' : 'edit')
    const fresh = plan.edit.filter((f) => !back.includes(f))
    return {
      context: [
        fresh.length &&
          `【面板】已自动 p4 edit 进 default changelist：${fresh.map(rel).join('、')}（不用再手动 edit）。`,
        back.length && revived(back),
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }

  const revived = (files: string[]) =>
    `【面板】这些文件在 P4 里标着删除还没提交，又有了新内容，已改记成对原文件的改动（留在原来的 changelist）：${files.map(rel).join('、')}。不要再 p4 delete 它们，除非用户就是要删。`

  const after = async (facts: HookFacts) => {
    // 兜底：命令行里自己 p4 edit 的、钩子之前没认出来的，P4 报了「不是最新 / 别人打开着」就补一句（同一对话同一行只补一次）
    const out = facts.tool?.kind === 'shell' ? (facts.tool.result?.output ?? '') : ''
    if (facts.tool?.kind === 'shell' && p4Reshuffles(String(facts.tool.input.command ?? ''))) openedAt.clear()
    const mine = asked.get(taskId) ?? new Set<string>()
    const lines = p4ConflictLines(out).filter((l) => !mine.has(l))
    let note = ''
    if (lines.length) {
      for (const l of lines) mine.add(l)
      asked.set(taskId, mine)
      note = `【面板】P4 说这些文件本地不是最新或别人也打开着：${lines.join('；')}。如果是没法合并的资源（表格、UE 资源、图片），先别改，问用户是先只 sync 这几个文件、等别人提交，还是直接改。`
    }
    const edited = going.get(facts.tool?.id ?? '')?.edited ?? []
    note = [note, await settleGone(facts)].filter(Boolean).join('\n')
    const files = [...new Set([...targets(facts).all, ...edited])]
      .map((f) => toAdd.get(key(f)))
      .filter((f): f is string => !!f && existsSync(f))
    if (!files.length) return note
    for (const f of files) toAdd.delete(key(f))
    const bad = await p4Open(run, 'add', files)
    if (bad)
      return [
        note,
        `【面板】新文件自动 p4 add 失败（${said('add', bad)}）：先自己 p4 add 进 default changelist，失败原因原样告诉用户。`,
      ]
        .filter(Boolean)
        .join('\n')
    for (const f of files) nowOpen(f)
    const back = files.filter((f) => dropped.delete(key(f)))
    return [note, back.length && revived(back)].filter(Boolean).join('\n')
  }

  /** 磁盘上没了的、改了名的登记进 P4；登记过删除、又被命令写出来的改记成改动。返回要补给模型的话 */
  const settleGone = async (facts: HookFacts) => {
    const id = facts.tool?.id ?? ''
    const may = going.get(id)
    going.delete(id)
    const r = may && (await recordGone(run, cwd, may))
    const mine = goneBy.get(taskId) ?? new Map<string, string>()
    for (const { file, action, change } of r?.was ?? []) {
      states.set(key(file), action ? 'open' : 'edit')
      if (/^\d+$/.test(change) && action) changes.set(key(file), change)
    }
    for (const f of [...(r?.deleted ?? []), ...(r?.moved.map((m) => m.from) ?? [])]) {
      openedAt.delete(key(f))
      mine.set(key(f), f)
    }
    for (const { to } of r?.moved ?? []) {
      if (!states.has(key(to))) states.set(key(to), 'add')
      nowOpen(to)
      toAdd.delete(key(to))
      mine.delete(key(to))
    }
    if (mine.size) goneBy.set(taskId, mine)
    // 改文件工具这次写的由 after 照 toAdd 处理，这里只管命令写出来的
    const named = new Set(targets(facts).all.map(key))
    const written = [...mine.values()].filter((f) => existsSync(f))
    for (const f of written) mine.delete(key(f))
    const again = written.filter((f) => !(named.has(key(f)) && toAdd.has(key(f))))
    const back = again.length ? ((await p4WritePlan(run, again)).dropped ?? []) : []
    const bad = await p4Open(run, 'add', back)
    return [
      r && goneNote(r, rel),
      back.length &&
        (bad
          ? `【面板】${back.map(rel).join('、')} 在 P4 里标着删除，又有了新内容，没能改记成改动（${said('add', bad)}）：不处理的话提交时库里的文件会被删掉，告诉用户。`
          : revived(back)),
    ]
      .filter(Boolean)
      .join('\n')
  }

  const was = (abs: string) => {
    const st = states.get(key(abs))
    if (st) states.set(key(abs), 'open')
    return st
  }

  return { before, after, was, change: (abs) => changes.get(key(abs)) }
}

/** 失败原因前面写明是哪条命令；统一入口给的（超时、起不来）自己已经带了 */
const said = (verb: string, why: string) => (why.startsWith('p4 ') ? why : `p4 ${verb}：${why}`)

/** 拦下原因里每个文件的一句说明：落后几版、几个人打开着 */
function staleWhy(s: { have: number; head: number; others?: number }) {
  const parts = []
  if (s.have < s.head) parts.push(`本地 #${s.have}，最新 #${s.head}`)
  if (s.others) parts.push(`另有 ${s.others} 处打开着`)
  return parts.join('，')
}
