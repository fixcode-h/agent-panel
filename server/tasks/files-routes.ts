import { type Context } from 'hono'
import { gitFileDiff, gitNumstat } from '../exec/git.ts'
import { changeList, convChanges, fileSpans, parseScope, scopeChanges } from '../../shared/conv-changes.ts'
import { uploadFileOf } from '../uploads.ts'
import {
  listDir,
  listLevel,
  rawInDir,
  readInDir,
  revealInDir,
  searchInDir,
  searchNameInDir,
  writeInDir,
  diffInDir,
} from '../files.ts'
import { projectFormat } from '../file-format.ts'
import { getSettings } from '../settings.ts'
import path from 'node:path'
import { sessionInfo } from '../session-bar.ts'
import { t } from '../../shared/i18n.ts'
import { turnRecords } from '../../shared/turn/turn-records.ts'
import { unkeptWhy } from '../../shared/turn/unkept.ts'
import type { TasksScope } from './scope.ts'
import { currentTask } from './read.ts'
import { z } from 'zod'
import { turnOutputsContract } from '../../shared/api-contract/turn-outputs.ts'
import { turnOutputs } from '../turn/outputs.ts'
import { spansFileDiff } from '../turn/spans.ts'

/**
 * 要改的文件相对任务目录的路径：Agent 输出里常写绝对路径，落在任务目录里面的换成相对路径交给 writeInDir
 * （它只收相对路径、还会再校验一遍链接越界）；在外面的返回 null，不给改
 */
function relInDir(dir: string, want: string) {
  const root = path.resolve(dir)
  const full = path.resolve(root, want)
  const rel = path.relative(root, full)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null
}

/**
 * 对话工作目录里的文件：改动差异、会话栏、文件树、读文件和看图、在文件管理器里打开。
 */
export function registerFileRoutes(s: TasksScope) {
  // 一个改动文件的差异：git 仓库和任务开始时的提交比；不是仓库时拼出 Agent 改这个文件时给出的改动
  s.routes.get('/:id/diff', async (c) => {
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const file = c.req.query('path') ?? ''
    if (!changeList(tk).some((x) => x.path === file)) return s.bad(c, t('这个文件不在任务的改动里'))
    const dir = await s.taskDir(tk)
    // 导入的任务改的是别人电脑上的文件，只能拼出 Agent 当时给出的改动
    const isGit = !tk.imported && !!dir && (await gitNumstat(dir, tk.baseRef).catch(() => null)) !== null
    if (isGit) {
      const diff = await gitFileDiff(dir, tk.baseRef, file)
      return c.json({ path: file, dir, diff, git: true, before: file in tk.baseline })
    }
    // 不是 git，但每一轮都有留底（ADR 0112）：按各轮的留底拼，还能单独撤销。正在回复的那一轮还没收，照旧看工具给的改动
    // 撤回时截掉、文件留着的那几轮也在：右栏还列着它们改的
    const turns = turnRecords(tk)
    const ch = convChanges(turns)
    const why = ch.unkept.find((x) => x.path === file)?.why
    const patches = tk.messages
      .flatMap((m) => m.tools)
      .filter((x) => x.kind === 'edit' && x.label === file && x.input)
      .map((x) => x.input!)
    // 只用命令改过的，工具没给过它的改动
    const now = tk.working && patches.length > 0
    if (!tk.imported && dir && !now && !why && ch.turns.length && ch.files.some((x) => x.path === file)) {
      const diff = await spansFileDiff(dir, fileSpans(turns, file), file).catch(() => '')
      if (diff) return c.json({ path: file, dir, diff, git: false, before: false, kept: true })
    }
    const note = why && { note: unkeptWhy(why) }
    return c.json({ path: file, dir, diff: patches.join('\n'), git: false, before: false, ...note })
  })

  // 一轮改动里一个文件的差异（总结下面的改动卡片点开文件）：只看这一轮自己的改动
  s.routes.get('/:id/turn-diff', async (c) => {
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const file = c.req.query('path') ?? ''
    const ch = tk.messages.find((m) => m.id === c.req.query('msg'))?.turnChanges
    if (!ch || !ch.files.some((x) => x.path === file)) return s.bad(c, t('这个文件不在这一轮的改动里'))
    const dir = await s.taskDir(tk)
    if (!dir || tk.imported) return s.bad(c, t('导入的任务看不到对方电脑上的文件'))
    try {
      return c.json({ path: file, diff: await spansFileDiff(dir, ch.spans, file) })
    } catch (e) {
      return s.bad(c, (e as Error).message)
    }
  })

  // 本轮产出（对话停下后完成依据上面那张卡片）：这一轮改过的能直接看的文件，新建还是修改、多大
  s.routes.post('/:id/turn-outputs', async (c) => {
    const p = turnOutputsContract.outputs.body.safeParse(await c.req.json())
    if (!p.success) return s.bad(c, z.prettifyError(p.error))
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const dir = await s.taskDir(tk)
    // 导入的任务看不到对方电脑上的文件：没有产出可列，卡片不显示
    if (!dir || tk.imported) return c.json({ files: [] })
    try {
      return c.json({ files: await turnOutputs(dir, turnRecords(tk), p.data.msgs, p.data.paths) })
    } catch (e) {
      return s.bad(c, (e as Error).message)
    }
  })

  // 整个对话里一个文件的差异（对话停下后最后面那张改动卡片点开文件）：各轮的改动按先后拼起来，撤销过的那几轮不算
  s.routes.get('/:id/conv-diff', async (c) => {
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const file = c.req.query('path') ?? ''
    // scope=round：改动卡片切在「这一轮」时只拼这一轮的几段
    const ch = scopeChanges(tk.messages, parseScope(c.req.query('scope')))
    if (!ch.files.some((x) => x.path === file)) return s.bad(c, t('这个文件不在这个对话的改动里'))
    const dir = await s.taskDir(tk)
    if (!dir || tk.imported) return s.bad(c, t('导入的任务看不到对方电脑上的文件'))
    const spans = fileSpans(
      tk.messages.filter((m) => ch.turns.includes(m.id)),
      file,
    )
    try {
      return c.json({ path: file, diff: await spansFileDiff(dir, spans, file) })
    } catch (e) {
      return s.bad(c, (e as Error).message)
    }
  })

  // 会话栏：环境、说明文件、Skill、新建的文件；cli 是这个对话当前用的 CLI（页面按角色算好传来）
  s.routes.get('/:id/session', async (c) => {
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    return c.json(await sessionInfo(tk, tk.imported ? '' : await s.taskDir(tk), c.req.query('cli') ?? ''))
  })

  /** 任务的工作目录；导入的任务没有本机目录，读文件时直接拒绝 */
  const readableDir = async (id: string | undefined) => {
    const tk = id ? await currentTask(s, id) : null
    if (!tk) throw Object.assign(new Error(t('任务不存在')), { status: 404 })
    if (tk.imported) throw Object.assign(new Error(t('导入的任务看不到对方电脑上的文件')), { status: 400 })
    const dir = await s.taskDir(tk)
    if (!dir) throw Object.assign(new Error(t('任务没有工作目录')), { status: 404 })
    return dir
  }

  /** 拿到任务目录跑一段；读不了时按原因返回错误 */
  const inTaskDir = async (c: Context, run: (dir: string) => Promise<Response>) => {
    try {
      return await run(await readableDir(c.req.param('id')))
    } catch (e) {
      // 路径越界、不是图片这类参数问题按 400；任务或目录找不到的情况自己带上 404
      // 保存时文件被别人改过给 409，页面据此问要不要覆盖
      const status = (e as { status?: 400 | 404 | 409 }).status ?? 400
      return s.bad(c, (e as Error).message, status)
    }
  }

  // 任务目录的根信息：右栏的文件系统，独立分支时是 worktree 目录
  s.routes.get('/:id/files', (c) => inTaskDir(c, async (dir) => c.json(await listDir(dir))))

  // 任务目录里列一层：展开目录时读它的直接子项
  s.routes.get('/:id/files/list', (c) =>
    inTaskDir(c, async (dir) =>
      c.json(await listLevel(dir, c.req.query('path') ?? '', { refresh: c.req.query('refresh') === '1' })),
    ),
  )

  // 任务目录里搜索：默认按文件名，content 按内容
  s.routes.get('/:id/files/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim()
    if (!q) return c.json({ files: [], truncated: false })
    const name = (c.req.query('mode') ?? 'content') === 'name'
    return inTaskDir(c, async (dir) => c.json(name ? await searchNameInDir(dir, q) : await searchInDir(dir, q)))
  })

  // Agent 输出里提到的文件：读出内容给任务页显示。只能读任务目录里面的文件和上传的附件
  s.routes.get('/:id/file', async (c) => {
    const want = (c.req.query('path') ?? '').trim()
    if (!want) return s.bad(c, t('缺少文件路径'))
    const up = uploadFileOf(want)
    if (up) {
      const dir = path.dirname(up)
      // 附件是上传时拷进数据目录的副本，改它没有意义，不给编辑
      return c.json({ ...(await readInDir(dir, path.basename(up))), dir, editable: false })
    }
    // 读哪里都行（交接文件、项目外的文件），改只限任务目录里面
    return inTaskDir(c, async (dir) =>
      c.json({ ...(await readInDir(dir, want)), dir, editable: !!relInDir(dir, want) }),
    )
  })

  // 文件弹窗里改完保存：只能写任务目录里已有的文件（路径走 into() 校验），编码和换行按项目设置
  s.routes.put('/:id/file', async (c) => {
    const {
      path: file,
      content,
      mtime,
    } = (await c.req.json().catch(() => ({}))) as { path?: unknown; content?: unknown; mtime?: unknown }
    const want = typeof file === 'string' ? file.trim() : ''
    if (!want || typeof content !== 'string') return s.bad(c, t('参数不对'))
    if (uploadFileOf(want)) return s.bad(c, t('附件不能在这里修改'))
    return inTaskDir(c, async (dir) => {
      const rel = relInDir(dir, want)
      if (!rel) return s.bad(c, t('只能修改任务目录里的文件'))
      const tk = await currentTask(s, c.req.param('id'))
      const project = tk?.projectId ? await s.deps.projects.get(tk.projectId) : null
      const format = projectFormat(project ?? undefined, await getSettings())
      return c.json(await writeInDir(dir, rel, content, format, typeof mtime === 'string' ? mtime : undefined))
    })
  })

  // 文件弹窗的「查看改动」：任务目录里的文件和 git 的 HEAD 比（和文件浏览页同一套）
  s.routes.get('/:id/file/diff', async (c) => {
    const want = (c.req.query('path') ?? '').trim()
    if (!want) return s.bad(c, t('缺少文件路径'))
    return inTaskDir(c, async (dir) => {
      const rel = relInDir(dir, want)
      if (!rel) return s.bad(c, t('只能查看任务目录里文件的改动'))
      return c.json(await diffInDir(dir, rel))
    })
  })

  // 读到的文件是图片时给页面看图：返回原始内容，只能读任务目录里面的文件和上传的附件
  s.routes.get('/:id/file/raw', async (c) => {
    const want = (c.req.query('path') ?? '').trim()
    if (!want) return s.bad(c, t('缺少文件路径'))
    const up = uploadFileOf(want)
    if (up) {
      try {
        const { type, buf } = await rawInDir(path.dirname(up), path.basename(up))
        return c.body(new Uint8Array(buf), 200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=60' })
      } catch (e) {
        return s.bad(c, (e as Error).message, 404)
      }
    }
    return inTaskDir(c, async (dir) => {
      const { type, buf } = await rawInDir(dir, want)
      return c.body(new Uint8Array(buf), 200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=60' })
    })
  })

  // 在系统的文件管理器里打开这个文件所在的文件夹并选中它；传空路径时打开任务目录
  // （只能打开任务目录里面的文件）
  s.routes.post('/:id/reveal', async (c) => {
    const { path: file } = (await c.req.json().catch(() => ({}))) as { path?: string }
    const want = String(file ?? '').trim()
    return inTaskDir(c, async (dir) => {
      await revealInDir(dir, want)
      return c.json({ ok: true, dir })
    })
  })

  return { readableDir }
}
