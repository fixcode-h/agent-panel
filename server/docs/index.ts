/**
 * 项目说明文件（AGENTS.md、CLAUDE.md…）：读、写，以及让 AI 优化（server/oneshot）。
 * 只认 shared/docs.ts 里列出的文件名，不能借这个接口读写项目里的其他文件。
 */
import { askSession } from '../asks.ts'
import { Hono, type Context } from 'hono'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { CLIS } from '../../shared/clis.ts'
import {
  docFiles,
  type DocFile,
  DOC_MAX,
  DocOptimizeInput,
  DocWrite,
  docOptimizePrompt,
  extractDoc,
  type DocJob,
  type ProjectDoc,
  type ProjectDocSaved,
  type ProjectDocs,
} from '../../shared/docs.ts'
import type { Agent, Project } from '../../shared/schema.ts'
import { docGroupApi } from './group-api.ts'
import { agentRun } from '../../shared/settings.ts'
import { log } from '../log.ts'
import { addText, askOneshot, oneshotBlocked, oneshotBy } from '../oneshot/index.ts'
import { getSettings } from '../settings.ts'
import { projectFormat, writeTextFile } from '../file-format.ts'
import { trackWrite, untrackedText } from '../project-data/index.ts'
import { t } from '../../shared/i18n.ts'

export function docsApi(deps: {
  projects: { get(id: string): Promise<Project | null> }
  agents: { list(): Promise<Agent[]> }
}) {
  const jobs = new Map<string, DocJob & { abort: AbortController; at: number }>()
  const view = ({ abort, at, ...j }: DocJob & { abort: AbortController; at: number }): DocJob => j
  const bad = (c: Context, error: string, status: 400 | 404 = 400) => c.json({ error }, status)
  setInterval(() => {
    for (const [id, j] of jobs) if (j.status !== 'running' && Date.now() - j.at > 3600_000) jobs.delete(id)
  }, 600_000).unref()

  /** 项目目录：项目不存在或目录不在了都报错 */
  async function dirOf(id: string) {
    const p = await deps.projects.get(id)
    if (!p) throw new Error(t('项目不存在'))
    const s = p.path ? await stat(p.path).catch(() => null) : null
    if (!s?.isDirectory()) throw new Error(t('项目目录不存在：{dir}', { dir: p.path || t('（未设置）') }))
    return p.path
  }

  async function read(dir: string, file: DocFile): Promise<ProjectDoc> {
    const full = path.join(dir, file)
    const s = await stat(full).catch(() => null)
    if (!s?.isFile()) return { path: file, exists: false, content: '', bytes: 0 }
    if (s.size > DOC_MAX) return { path: file, exists: true, content: '', bytes: s.size, tooLarge: true }
    // 去掉 UTF-8 的 BOM：编辑器里看不到，留在内容里会让「有没有改动」的判断一直不相等
    const raw = await readFile(full, 'utf8')
    return { path: file, exists: true, content: raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw, bytes: s.size }
  }

  /** inProject：要读项目里的代码核对，走供应商的也交给 CLI 跑 */
  type RunInput = { cli: string; model: string; effort: string; path: string; prompt: string; inProject?: boolean }
  async function run(job: DocJob & { abort: AbortController }, input: RunInput, dir: string, projectId: string) {
    const settings = await getSettings()
    const r0 = agentRun({ cli: input.cli, model: input.model, effort: input.effort }, settings)
    const ask = { job: 'docs' as const, run: r0, settings, needsCli: input.inProject }
    const by = oneshotBy(ask)
    let text = ''
    log.info('docs', `用 ${by} 优化 ${input.path}`, { dir })
    const asks = askSession(`doc:${job.id}`, () => job.abort.abort())
    const r = await askOneshot({
      ...ask,
      prompt: input.prompt,
      project: projectId,
      signal: job.abort.signal,
      // 在项目目录里运行，能看代码核对；权限用只读（不写就是），不会改文件
      cli: { cwd: dir, askUser: asks.askUser, onAsk: asks.onAsk },
      onEvent: (ev) => {
        text = addText(text, ev)
        if (ev.type === 'thinking') job.thinking = (ev.delta ? (job.thinking ?? '') + ev.text : ev.text).slice(-1500)
        else if (ev.type === 'tool') job.tools = [...(job.tools ?? []), ev.tool.label].slice(-5)
        job.text = text.split('```')[0].trim()
        job.outChars = text.length
      },
    }).finally(asks.done)
    const fail = (error: string) => {
      job.status = 'failed'
      job.error = error
      log.warn('docs', `优化 ${input.path} 失败`, error)
    }
    if (r.error) return fail(r.error)
    const ex = extractDoc(r.text)
    if (!ex.content?.trim()) return fail(t('{cli} 没有按格式给出新的文件内容，可以再试一次', { cli: by }))
    job.text = ex.rest
    job.result = ex.content
    job.status = 'done'
  }

  const routes = new Hono()
    .get('/:id', async (c) => {
      try {
        const dir = await dirOf(c.req.param('id'))
        const files = await Promise.all(docFiles().map((f) => read(dir, f)))
        return c.json({ dir, files } satisfies ProjectDocs)
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    .put('/:id', async (c) => {
      const p = DocWrite.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      try {
        const dir = await dirOf(c.req.param('id'))
        const full = path.join(dir, p.data.path)
        await mkdir(path.dirname(full), { recursive: true })
        // 按项目设置（没设时跟随全局）的编码和换行符写：默认 UTF-8 无 BOM + LF
        const project = await deps.projects.get(c.req.param('id'))
        const format = projectFormat(project ?? undefined, await getSettings())
        const untracked = untrackedText(await trackWrite(full, (f) => writeTextFile(f, p.data.content, format)))
        log.info('docs', `保存 ${p.data.path}`, { dir, bytes: Buffer.byteLength(p.data.content) })
        return c.json({ ...(await read(dir, p.data.path)), ...(untracked && { untracked }) } satisfies ProjectDocSaved)
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    .post('/:id/optimize', async (c) => {
      const p = DocOptimizeInput.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const input = p.data
      let dir: string
      try {
        dir = await dirOf(c.req.param('id'))
      } catch (e) {
        return bad(c, (e as Error).message)
      }
      const readers = CLIS.filter((d) => d.docs.includes(input.path)).map((d) => d.name)
      const prompt = docOptimizePrompt(input, readers)
      return start(c, { ...input, prompt, inProject: true }, dir, c.req.param('id'))
    })
    // P4 / SVN 各分支共用的文档根：项目设置里看、改（server/docs/group-api.ts）
    .route('/', docGroupApi(deps))

  /** 开始一次优化：检查选的模型能用，走 CLI 的在 dir 里只读运行，结果用 /doc-jobs 查 */
  async function start(c: Context, input: RunInput, dir: string, projectId = '') {
    const settings = await getSettings()
    const why = oneshotBlocked({ run: agentRun(input, settings), settings, needsCli: input.inProject })
    if (why) return bad(c, why)
    const job = {
      id: randomUUID(),
      path: input.path,
      status: 'running' as const,
      text: '',
      startedAt: Date.now(),
      abort: new AbortController(),
      at: Date.now(),
    }
    jobs.set(job.id, job)
    run(job, input, dir, projectId)
      .catch((e) => {
        ;(job as DocJob).status = 'failed'
        ;(job as DocJob).error = (e as Error).message
      })
      .finally(() => (job.at = Date.now()))
    return c.json(view(job), 201)
  }

  const jobRoutes = new Hono()
    .get('/:id', (c) => {
      const j = jobs.get(c.req.param('id'))
      return j ? c.json(view(j)) : bad(c, t('找不到这次优化，可能已过期'), 404)
    })
    .post('/:id/stop', (c) => {
      const j = jobs.get(c.req.param('id'))
      if (!j) return bad(c, t('找不到这次优化'), 404)
      j.abort.abort()
      return c.json(view(j))
    })
  return { routes, jobRoutes, start }
}
