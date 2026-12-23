/**
 * 界面检查用的预置数据：把 demo-db.json 装进真实服务端。
 *
 * 走的是面板自己的「导入数据」接口（POST /data/import，设置 → 数据里那个按钮）：不往数据目录里硬写文件，
 * 存储布局变了由服务端的迁移管，这里只负责把数据摆成备份文件的样子。
 * 重构设计 2026-12-18 第五期：界面检查从演示后端（已删）迁到真服务端，分片靠它拿到和以前一样的画面。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { zip } from '../../../server/zip.ts'

const SEED = path.join(import.meta.dirname, 'demo-db.json')
/** 预置数据里项目路径的前缀：装进去时换成这次临时建出来的真实目录 */
const DEMO_HOME = '/home/demo'
/** 要建出来的项目目录和它们的分支（第一个是当前分支）；预置数据里的「旧官网」故意没有目录 */
const REPOS = {
  'code/web-shop': ['main', 'feat/checkout', 'fix/cart-total'],
  'code/admin-console': ['develop', 'main', 'release/2.0'],
  'code/game-client': ['release/1.2', 'develop', 'main'],
}
/** 1×1 的 PNG：预置数据里提到的截图文件 */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g

/** 时间都是按「几天前」预置的：整体平移到现在，「今天」「3 天前」这些显示才和快照时一样 */
function shiftDates(text, snapshotAt) {
  const delta = Date.now() - Date.parse(snapshotAt)
  return text.replace(ISO, (s) => new Date(Date.parse(s) + delta).toISOString())
}

/**
 * 把界面检查（服务端、浏览器、预置数据）的时区拨到「现在的钟点和拍快照时差不多」：时间整体平移只保住了「几小时前」，
 * 保不住「是不是今天」。快照是 UTC 早上四点前后拍的，CI 凌晨跑时快照当天早些时候的对话平移后会掉到昨天，
 * 「按天」的工作总结就提炼不到它们（2026-12-19 凌晨 misc 分片失败）。按快照的 UTC 钟点挑一个整点时区，
 * 让本地钟点落在快照钟点之后一小时内，「今天」「昨天」的划分就和快照时一样。要在起服务端和浏览器之前调，子进程继承 TZ
 */
export function pinSeedClock() {
  const { snapshotAt } = JSON.parse(readFileSync(SEED, 'utf8'))
  const HOUR = 3_600_000
  const tod = (ms) => ms % (24 * HOUR)
  let shift = Math.ceil((tod(Date.parse(snapshotAt)) - tod(Date.now())) / HOUR)
  shift = ((shift % 24) + 24) % 24
  if (shift > 14) shift -= 24
  // Etc/GMT 的正负号和通常写法相反：Etc/GMT-8 是东八区
  process.env.TZ = shift ? `Etc/GMT${shift > 0 ? '-' : '+'}${Math.abs(shift)}` : 'UTC'
}

/**
 * 定时计划例外：它们是按「每天 19:00」预置的（下一次是今天或明天的 19:00，运行记录是前几天的 19:00），
 * 整体平移会把钟点也带偏。按快照里「离那天 19:00 差几天、差多少毫秒」换算到今天
 */
function fixScheduleDates(schedules, rawSchedules, snapshotAt) {
  const DAY = 86_400_000
  const at19 = (ms) => new Date(ms).setHours(19, 0, 0, 0)
  // 快照是在 UTC 下拍的（pinSeedClock 之后本地时区可能不是 UTC）：快照那天的 19:00 按 UTC 算
  const [was, now] = [new Date(Date.parse(snapshotAt)).setUTCHours(19, 0, 0, 0), at19(Date.now())]
  // 今天的 19:00 已经过了：下一次是明天，前几天的记录不动
  const next = now > Date.now() ? now : now + DAY
  const move = (iso) => {
    const t = Date.parse(iso)
    const days = Math.round((was - t) / DAY)
    return new Date((days <= 0 ? next : now) - days * DAY + (t - (was - days * DAY))).toISOString()
  }
  const walk = (cur, raw) => {
    for (const [k, v] of Object.entries(raw ?? {})) {
      if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(v)) cur[k] = move(v)
      else if (v && typeof v === 'object') walk(cur[k], v)
    }
  }
  walk(schedules, rawSchedules)
}

const lines = (n, text) => Array.from({ length: n }, (_, i) => `${text} ${i + 1}`).join('\n') + '\n'

/**
 * 「商城前台」里那个带独立分支的对话：预置数据写的是假的提交号和别人电脑上的目录，
 * 真服务端要读改动、列产出就得有真的。这里建出分支目录和三个提交，返回它们的位置，装数据时替换进去
 */
function makeCartBadgeWorktree(repo, git) {
  const dir = path.join(path.dirname(repo), 'web-shop-worktrees', 'cart-badge')
  git('worktree', 'add', '-q', '-b', 'agent-panel/cart-badge', dir)
  const wt = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim()
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), text)
  }
  const commit = (message) => {
    wt('add', '-A')
    wt('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', message)
    return wt('rev-parse', 'HEAD')
  }
  // 这几个文件是真的代码（scripts/ui/seed/cart-files.json，改前改后各一份）：差异窗口要看 hunk、行内改动、
  // 整份删除和新建；工作总结也只收材料里原样出现过的代码行
  const code = JSON.parse(readFileSync(path.join(import.meta.dirname, 'cart-files.json'), 'utf8'))
  const badge = 'src/components/CartBadge.tsx'
  write(badge, code[badge].before)
  write('src/store/session.ts', lines(20, '// 会话'))
  write('src/store/cart.ts', code['src/store/cart.ts'].before)
  write('tests/cart.test.ts', code['tests/cart.test.ts'].before)
  // 项目文件清单里已经有这个按钮，这条对话里它是这一轮才新建的：改之前先拿掉，改动卡片才会标「新建」
  rmSync(path.join(dir, 'src/components/RestockButton.tsx'), { force: true })
  const before1 = commit('准备')
  write('src/store/session.ts', lines(28, '// 会话（改）'))
  const before = commit('会话')
  write(badge, code[badge].after)
  write('src/components/RestockButton.tsx', code['src/components/RestockButton.tsx'].after)
  write('src/store/cart.ts', code['src/store/cart.ts'].after)
  rmSync(path.join(dir, 'tests/cart.test.ts'))
  write('demo/cart-badge.html', '<!doctype html><title>购物车角标 · 示例页</title><p>购物车角标示例页</p>\n')
  write('.archify/cart/rag-pipeline.html', '<!doctype html><title>图</title><p>流程图</p>\n')
  write('docs/角标刷新问题-排查记录.md', '# 角标刷新问题\n\n排查记录。\n')
  write('ui-shots/cart-badge-after.png', TINY_PNG)
  const after = commit('修角标')
  return { dir, refs: { 'demo-before-1': before1, 'demo-before': before, 'demo-after': after } }
}

/** 两个子对话各自的独立分支：真的建出来，各带一个还没合回 main 的提交（环境弹窗的「n 个没合并」按 git 算） */
const KID_BRANCHES = ['agent-panel/eslint-rules', 'agent-panel/git-worktree']
function makeKidWorktrees(repo, git) {
  const dirs = {}
  for (const branch of KID_BRANCHES) {
    const name = branch.split('/').pop()
    const dir = path.join(path.dirname(repo), 'web-shop-worktrees', name)
    git('worktree', 'add', '-q', '-b', branch, dir)
    writeFileSync(path.join(dir, `${name}.md`), `# ${name}\n`)
    const wt = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' })
    wt('add', '-A')
    wt('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', name)
    dirs[branch] = dir
  }
  return dirs
}

/**
 * Bug 对话用的独立分支：项目目录里有购物车那两个文件和一份运行日志，分支目录里在这两个文件上加了排查日志（没提交）。
 * 「放到我的工作区 / 还原」「取日志」要真的有这些才做得成
 */
function makeBugWorktree(repo, git) {
  const cart = (dir) => path.join(dir, 'web/src/cart')
  mkdirSync(cart(repo), { recursive: true })
  for (const name of ['store.ts', 'badge.ts']) writeFileSync(path.join(cart(repo), name), lines(60, `// ${name}`))
  writeFileSync(path.join(repo, '.gitignore'), 'logs/\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '购物车')
  const dir = path.join(path.dirname(repo), 'web-shop-worktrees', 'bug')
  git('worktree', 'add', '-q', '-b', 'ap/bug', dir)
  for (const [name, tag] of [
    ['store.ts', 'L1'],
    ['badge.ts', 'L2'],
  ])
    writeFileSync(path.join(cart(dir), name), lines(60, `// ${name}`) + `console.log('[排查-角标] ${tag}')\n`)
  for (const root of [repo, dir]) {
    mkdirSync(path.join(root, 'logs'), { recursive: true })
    writeFileSync(path.join(root, 'logs/app.log'), lines(410, '启动日志') + '[排查-角标] L1 remove id=3 left=0\n')
  }
  return dir
}

/** 分片里写的占位分支目录（以前演示后端不看它是不是真的）：装数据时换成真的 Bug 分支目录 */
const PLACEHOLDER_WORKTREE = '/tmp/wt'
let bugWorktree = ''

/** 建项目目录，返回要替换进数据里的东西 */
const xmlEsc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const colName = (i) =>
  (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26))

/** 拼一个最小的 xlsx（每个格子都是内联字符串）：服务端真的解析它，文件窗口才有各张表可看 */
function xlsx(sheets) {
  const part = (name, text) => ({ name, data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${text}`) })
  const ns = 'http://schemas.openxmlformats.org'
  const rel = `${ns}/officeDocument/2006/relationships`
  const sheetXml = (rows) =>
    `<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (cells, r) =>
          `<row r="${r + 1}">${cells
            .map((v, c) => `<c r="${colName(c)}${r + 1}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`)
            .join('')}</row>`,
      )
      .join('')}</sheetData></worksheet>`
  return zip([
    part(
      '[Content_Types].xml',
      `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    ),
    part(
      '_rels/.rels',
      `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    part(
      'xl/workbook.xml',
      `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${sheets
        .map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    ),
    part(
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${ns}/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}</Relationships>`,
    ),
    ...sheets.map((s, i) => part(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s.rows))),
  ])
}

/**
 * 项目里的文件（文件面板、文件窗口、@ 找文件都读它）：清单和内容是演示项目「示例商店」那一份，xlsx 现拼。
 * 提交之后再留几处没提交的改动，文件树上的版本状态才有东西可看：改了两个、暂存了一个新文件、一个没跟踪的、删了一个
 */
function writeProjectFiles(dir) {
  const { files, sheets } = JSON.parse(readFileSync(path.join(import.meta.dirname, 'project-files.json'), 'utf8'))
  const write = (rel, data) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), data)
  }
  for (const [rel, text] of Object.entries(files)) write(rel, sheets[rel] ? xlsx(sheets[rel]) : text)
  return {
    // 第一次提交前：这两个先不进提交
    beforeCommit: (git) => git('rm', '-q', '--cached', 'src/components/CartBadge.tsx', 'src/pages/OrderList.tsx'),
    afterCommit: (git) => {
      git('add', 'src/components/CartBadge.tsx')
      for (const rel of ['src/api/cart.ts', 'src/store/cart.ts'])
        writeFileSync(path.join(dir, rel), `${files[rel]}\n// 还没提交的改动\n`)
      rmSync(path.join(dir, 'tests/cart.test.ts'))
    },
  }
}

/** 几个 Lua 脚本：工具网关改道（面板的查找补声明）、改完自动校验要真的有文件可找可查 */
function writeLua(dir) {
  // 导表工具试运行真的会跑它
  mkdirSync(path.join(dir, 'tools'), { recursive: true })
  writeFileSync(
    path.join(dir, 'tools/export_tables.py'),
    'import sys\nprint("读取 Design/Tables…")\nprint("导出", " ".join(sys.argv[1:]))\nprint("处理完成：12 项，0 个错误")\n',
  )
  const ui = path.join(dir, 'Content/Script/UI')
  mkdirSync(ui, { recursive: true })
  writeFileSync(
    path.join(ui, 'Bag.lua'),
    'local Bag = {}\n\nfunction Bag:OnSellAll()\n  for _, item in ipairs(self.items) do\n    self:Sell(item)\n  end\nend\n\nreturn Bag\n',
  )
  writeFileSync(
    path.join(ui, 'Shop.lua'),
    'local Shop = {}\n\nfunction Shop:Open(bag)\n  self.sellAll.OnClicked:Add(function()\n    bag:OnSellAll()\n  end)\nend\n\nreturn Shop\n',
  )
}

function makeRepos(home) {
  let cart = null
  for (const [rel, [current, ...others]] of Object.entries(REPOS)) {
    const dir = path.join(home, rel)
    mkdirSync(path.join(dir, 'src'), { recursive: true })
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' })
    git('init', '-q', '-b', current)
    writeFileSync(path.join(dir, 'README.md'), `# ${path.basename(rel)}\n`)
    if (rel === 'code/web-shop') writeLua(dir)
    const dirty = rel === 'code/web-shop' ? writeProjectFiles(dir) : null
    git('add', '.')
    dirty?.beforeCommit(git)
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
    for (const b of others) git('branch', b)
    if (rel === 'code/web-shop') {
      bugWorktree = makeBugWorktree(dir, git)
      cart = makeCartBadgeWorktree(dir, git)
      cart.kids = makeKidWorktrees(dir, git)
    }
    dirty?.afterCommit(git)
  }
  return cart
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64')
const unb64 = (text) => Buffer.from(text, 'base64').toString('utf8')
const KINDS = ['config', 'projects', 'tasks']
/** 导入碰上「有任务正在执行」时隔多久再试、最多试几次（合起来 20 秒） */
const IMPORT_RETRY_MS = 200
const IMPORT_RETRIES = 100

/** 把数据摆成备份文件：左边是数据目录里的相对路径 */
function toFiles(db) {
  const files = {
    'settings.json': b64(db.settings),
    'config/agents.json': b64(db.agents),
    'config/categories.json': b64(db.categories),
    'config/tags.json': b64(db.tags ?? []),
    'config/workflows.json': b64(db.workflows),
    'config/project-categories.json': b64(db.projectCategories),
    'config/schedules.json': b64(db.schedules ?? []),
    'config/global-lessons.json': b64({ lessons: db.globalLessons ?? [] }),
    'projects/projects.json': b64(db.projects),
    // 没列出来的文件（服务端自己写的配置、对话日志）原样带回去
    ...db.others,
  }
  for (const task of db.tasks ?? []) {
    const dir = task.projectId ? `tasks/projects/${task.projectId}` : 'tasks/chats'
    // 任务文件只带用户消息，全部消息一行一条放旁边（server/tasks/store.ts 开头的说明）
    files[`${dir}/${task.id}.json`] = b64({ ...task, messages: task.messages.filter((m) => m.role === 'user') })
    files[`${dir}/${task.id}.messages.jsonl`] = Buffer.from(
      task.messages.map((m) => JSON.stringify(m)).join('\n') + '\n',
    ).toString('base64')
  }
  return files
}

/** 有对话正在跑时服务端不让导入：刚点出来的一轮（假 CLI 很快）等它跑完再导，等不到就把服务端的原话抛出去 */
/**
 * 最近一次换预置数据是什么时候结束的（进行中是 Infinity）。导入是先清目录再写回去，中间那一下对话不在，
 * 开着的页面这时每秒问一次用量之类的接口，会拿到一条「任务不存在」的 400，浏览器记成控制台报错。
 * 这是检查自己换数据造成的、和页面无关，harness 用 importingData() 把这一小段里的 4xx 放过
 * （并行跑界面检查时偶发，机器忙时清和写之间拖得久）
 */
let importEndedAt = 0
const IMPORT_GRACE_MS = 2000
export const importingData = () => Date.now() - importEndedAt < IMPORT_GRACE_MS

async function importData(api, db) {
  importEndedAt = Infinity
  try {
    return await importDataOnce(api, db)
  } finally {
    importEndedAt = Date.now()
  }
}

async function importDataOnce(api, db) {
  for (const task of db.tasks ?? [])
    if (task.worktree?.path === PLACEHOLDER_WORKTREE && bugWorktree) task.worktree.path = bugWorktree
  const body = {
    app: 'agent-panel',
    version: 1,
    exportedAt: new Date().toISOString(),
    kinds: KINDS,
    files: toFiles(db),
  }
  for (let left = IMPORT_RETRIES; ; left--) {
    try {
      return await api.call('POST', '/data/import', body)
    } catch (e) {
      // ENOTEMPTY：导入先清目录，正好有对话在收尾往里写，再来一次就过
      if (left <= 0 || !/-> 409 |ENOTEMPTY/.test(String(e?.message))) throw e
      await api.sleep(IMPORT_RETRY_MS)
    }
  }
}

/** 预置数据里那些项目目录建在哪（分片要往项目里写文件时用，例如给运行日志追加几行） */
/** 一个像素的 PNG：预置附件要一张真的能解码的图 */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

export const demoHome = (api) => path.join(api.tmp, 'demo-home')

/**
 * 装预置数据。api 是端到端 harness 给的那一套（call、tmp、fake）。
 * patch(db) 在装之前改数据（造一个等确认的 Bug、把某个对话改成出错…），和以前分片里改演示数据是同一个写法。
 * 返回装进去的数据（路径、时间已经换好），分片要按 id 找对话时用
 */
export async function seedDemo(api, patch) {
  const home = demoHome(api)
  const cart = makeRepos(home)
  const raw = JSON.parse(readFileSync(SEED, 'utf8'))
  // 预置消息里的附件（/demo/uploads/seed/…）指到数据目录里真的有的文件，不然缩略图和大图都是 404
  const uploads = path.join(api.dataDir, 'uploads/seed')
  mkdirSync(uploads, { recursive: true })
  writeFileSync(path.join(uploads, '报错截图.png'), ONE_PIXEL_PNG)
  const db = JSON.parse(
    shiftDates(JSON.stringify(raw.db), raw.snapshotAt)
      .replaceAll(DEMO_HOME, home)
      .replaceAll('/demo/uploads/seed', uploads.replaceAll('\\', '/')),
  )
  fixScheduleDates(db.schedules ?? [], raw.db.schedules ?? [], raw.snapshotAt)
  // 「我不在」：一条自动选过的记录挂在第一个项目对话上，总览上看得到、点「去改」能回到那个对话
  const first = db.tasks.find((x) => x.projectId && !x.parentTaskId && !x.archived)
  const pick = {
    id: 'demo-away-1',
    taskId: first.id,
    projectId: first.projectId,
    taskTitle: first.title,
    items: [{ question: '新加的配置项放在哪个文件？', picked: '放进现有的 settings.ts（推荐）' }],
    at: new Date(Date.now() - 40 * 60_000).toISOString(),
  }
  ;(db.others ??= {})['config/away.json'] = b64({ on: false, since: '', picks: [pick] })
  // 假的提交号和分支目录换成刚建出来的真的
  for (const task of db.tasks) {
    if (task.worktree?.branch === 'agent-panel/cart-badge') {
      task.worktree.path = cart.dir
      // 右栏「改动」里点开文件看的是从这个提交到现在的差异：指到最后一轮动手之前
      task.baseRef = cart.refs['demo-before']
    }
    if (cart.kids[task.worktree?.branch]) task.worktree.path = cart.kids[task.worktree.branch]
    for (const m of task.messages)
      for (const span of m.turnChanges?.spans ?? []) {
        span.from = cart.refs[span.from] ?? span.from
        span.to = cart.refs[span.to] ?? span.to
      }
  }
  // 各 CLI 指到假 CLI：预置数据里的命令是演示用的名字，真服务端上跑不起来
  db.settings.clis = Object.fromEntries(
    ['claude', 'codex', 'commandcode', 'pi'].map((id) => [
      id,
      { ...db.settings.clis?.[id], enabled: true, command: api.fake },
    ]),
  )
  addChatDirs(api, db)
  patch?.(db)
  await importData(api, db)
  await addExperience(api, db)
  await addCustomTools(api, db)
  await addSummaries(api)
  return db
}

/**
 * 存下来的工作总结：昨天两份、前天一份、上周一份周报（报告树按天、按周分组才有内容）。
 * 走保存报告的接口，正文是服务端按条目拼的；日期按今天往前推
 */
async function addSummaries(api) {
  const { summaryPeriod } = await import('../../../shared/summary/index.ts')
  const DAY = 86_400_000
  const key = (ms) => {
    const d = new Date(ms)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  for (const r of JSON.parse(readFileSync(path.join(import.meta.dirname, 'summary-reports.json'), 'utf8'))) {
    const win = summaryPeriod(r.grain, new Date(Date.now() - r.daysAgo * DAY))
    await api.call('POST', '/summary', {
      source: r.source,
      grain: r.grain,
      from: win.fromDay,
      to: win.toDay,
      projectNames: r.projectNames,
      taskCount: r.taskCount,
      reportCount: r.reportCount,
      cli: 'claude',
      items: r.items.map((it, i) => ({
        ...it,
        id: `seed-${r.daysAgo}-${r.items.length}-${i}`,
        progress: it.progress.map((x) => ({ day: key(win.start + x.dayFromStart * DAY), text: x.text })),
      })),
    })
  }
}

/**
 * 自建工具和程序位置（管理页、斜杠菜单、改完 Lua 自动校验都看它）：工具是项目文档目录和数据目录里一个工具一个文件，
 * 直接放文件（走保存接口会把版本和历史重置）。luac 是一个假的：文件名带 Shop 的报一处语法错，校验那一行才有内容；
 * 程序位置留一条文件不在了的，看界面怎么标
 */
async function addCustomTools(api, db) {
  const tools = path.join(demoHome(api), 'tools')
  mkdirSync(tools, { recursive: true })
  const luac = path.join(tools, 'luac')
  writeFileSync(
    luac,
    `#!/bin/sh\nfor f; do case "$f" in *Shop*) echo "luac: $f:12: unexpected symbol near 'end'" >&2; exit 1;; esac; done\n`,
    { mode: 0o755 },
  )
  const exporter = path.join(tools, 'TableExporter.exe')
  writeFileSync(exporter, '')
  const entries = JSON.parse(readFileSync(path.join(import.meta.dirname, 'custom-tools.json'), 'utf8'))
  const put = (dir, tool) => {
    const run = { ...tool.run, command: tool.run.command.replace(/^luac /, `${luac} `) }
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${tool.id}.json`), JSON.stringify({ ...tool, run }, null, 2))
  }
  const programs = [
    { name: 'luac', path: luac, note: 'Lua 5.4 语法检查', at: '2026-11-26T03:10:00.000Z', by: '修复背包出售按钮' },
    { name: 'TableExporter', path: exporter, note: '导表，单表加 -sheet', at: '2026-11-25T08:00:00.000Z', by: '我' },
    { name: 'texconv', path: '/opt/old-tools/texconv', note: '', at: '2026-11-10T02:00:00.000Z', by: '贴图压缩' },
  ]
  const byProject = { '': programs }
  for (const p of db.projects) {
    const where = await api.call('GET', `/custom-tools?projectId=${p.id}`)
    for (const e of entries) put(e.scope === 'project' ? where.projectDir : where.globalDir, e.tool)
    byProject[p.id] = programs
  }
  writeFileSync(path.join(api.dataDir, 'program-paths.json'), JSON.stringify(byProject, null, 2))
}

/**
 * 项目经验：对话里「学到经验」卡片提到的那几条要真的在项目的经验库里（卡片上的停用、删除、撤回都是改库），
 * 再加一条卡片没提到的。经验存在项目目录里、不在备份里，走经验自己的接口写
 */
async function addExperience(api, db) {
  for (const task of db.tasks) {
    const items = task.messages.flatMap((m) => m.learned?.items ?? []).map((x) => x.snapshot)
    if (!items.length) continue
    const extra = {
      ...items[0],
      id: 'e-demo-3',
      kind: 'command',
      title: '只跑支付模块的单测',
      body: '',
      keywords: ['测试', '支付', 'test'],
      paths: ['npm test -- src/payment'],
    }
    for (const item of [...items, extra])
      await api.call('POST', `/projects/${task.projectId}/experience/restore`, { item })
  }
  addHits(api, db)
}

/**
 * 经验、教训的命中记录（设置页「很久没用上」排序、教训的「升级为拦截」和知识页的去处都看它）：
 * 是数据目录里每个项目一个文件，不在备份里，也没有写入接口（只有 Agent 真的查到才记），直接写文件
 */
function addHits(api, db) {
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString()
  const hit = (count, days, more = {}) => ({
    count,
    lastAt: ago(days),
    taskIds: [],
    helped: 0,
    violated: 0,
    missed: 0,
    ...more,
  })
  const hits = {
    experience: { 'e-demo-1': hit(7, 0.2), 'e-demo-2': hit(2, 12) },
    lessons: {
      'demo-lesson-2': hit(4, 1, { helped: 1, violated: 2 }),
      'demo-lesson-1': hit(6, 0.5, { taskIds: ['t1', 't2', 't3'], helped: 3 }),
      'demo-lesson-4': hit(4, 2, { taskIds: ['t1', 't4', 't5'], helped: 2 }),
      'demo-lesson-6': hit(1, 3),
      'demo-lesson-7': hit(1, 4),
      'demo-lesson-8': hit(5, 1, { violated: 3 }),
      'demo-lesson-9': hit(3, 1, { helped: 1, violated: 1 }),
    },
  }
  const dir = path.join(api.dataDir, 'knowledge-hits')
  mkdirSync(dir, { recursive: true })
  for (const p of db.projects)
    writeFileSync(path.join(dir, `${p.id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`), JSON.stringify(hits))
}

/**
 * 对话的工作目录（数据目录下 chats/<对话 id>，设置 → 数据里能清理的那几行）：
 * 一个有记录的「抓网页快照」，一个记录已经删了、目录还在的。工作目录不在备份里，直接建在数据目录下
 */
function addChatDirs(api, db) {
  const chat = db.tasks.find((t) => !t.projectId && t.status === 'done')
  db.tasks.push({ ...structuredClone(chat), id: 'demo-flight', title: '抓网页快照', autoTitle: false })
  // 每个聊天都有自己的目录（真的聊过就有）：没有的话打开它右栏列文件会报 400
  for (const t of db.tasks) if (!t.projectId) mkdirSync(path.join(api.dataDir, 'chats', t.id), { recursive: true })
  const dirs = { 'demo-flight': ['snapshot.html', 'assets/app.js'], 'demo-orphan': ['notes.txt'] }
  for (const [id, files] of Object.entries(dirs))
    for (const rel of files) {
      const file = path.join(api.dataDir, 'chats', id, rel)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, lines(200, '示例内容'))
    }
}

/** 读出服务端上现有的数据（导出再拆开）。db 的形状和 seedDemo 的一样，tasks 带全部消息 */
export async function readData(api) {
  const { files } = await api.call('GET', `/data/export?kinds=${KINDS.join(',')}`)
  const json = (rel, fallback) => (files[rel] ? JSON.parse(unb64(files[rel])) : fallback)
  const db = {
    settings: json('settings.json', {}),
    agents: json('config/agents.json', []),
    categories: json('config/categories.json', []),
    tags: json('config/tags.json', []),
    workflows: json('config/workflows.json', []),
    projectCategories: json('config/project-categories.json', []),
    schedules: json('config/schedules.json', []),
    globalLessons: json('config/global-lessons.json', {}).lessons ?? [],
    projects: json('projects/projects.json', []),
    tasks: [],
    others: {},
  }
  const known = new Set(Object.keys(toFiles({ ...db, tasks: [] })))
  for (const [rel, text] of Object.entries(files)) {
    const task = /^tasks\/(?:projects\/[^/]+|chats)\/([^/]+)\.json$/.exec(rel)
    if (task) {
      const messages = files[rel.replace(/\.json$/, '.messages.jsonl')]
      // 同 id 后出现的盖掉前面的（消息文件是追加写的，见 server/tasks/messages-file.ts）
      const byId = new Map()
      for (const line of messages ? unb64(messages).split('\n').filter(Boolean) : []) {
        const m = JSON.parse(line)
        byId.set(m.id, m)
      }
      db.tasks.push({ ...JSON.parse(unb64(text)), messages: [...byId.values()] })
    } else if (!known.has(rel) && !rel.endsWith('.messages.jsonl')) db.others[rel] = text
  }
  return db
}

/** 把 readData 读出来、改过的数据整个写回去 */
export const writeData = (api, db) => importData(api, db)

/**
 * 跑到一半改服务端上现有的数据：导出 → patch(db) → 导回去。界面上点出来的改动都还在，
 * 只多了 patch 改的那几处
 */
export async function patchData(api, patch) {
  const db = await readData(api)
  patch(db)
  await importData(api, db)
  return db
}
