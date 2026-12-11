/**
 * 真实 API 评测集的固定任务（扩展 5，跑法见 eval.mjs）。
 *
 * 每个任务在一份全新的样例仓库上跑：仓库内容固定（下面的 SAMPLE），任务的提示词固定，
 * 跑完用 check 按仓库里的结果判断做没做对（只看文件和测试，不看模型的回复文字）。
 * 改这里的任务或样例仓库会让前后两次的数字没法比：要改就整组重跑「改之前」那一次。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

/** 样例仓库：一个没有依赖的小 Node 项目，测试用 node --test，几秒跑完 */
export const SAMPLE = {
  'package.json': JSON.stringify({ name: 'eval-sample', type: 'module', scripts: { test: 'node --test' } }, null, 2),
  'README.md':
    '# eval-sample\n\n评测用的小项目：src 下是几个工具函数，test 下是对应的测试，`node --test` 跑全部测试。\n',
  'src/math.js': `/** 两个数相加 */
export function sum(a, b) {
  return a + b
}

/** 平均数：空数组返回 0 */
export function mean(xs) {
  if (!xs.length) return 0
  return xs.reduce((n, x) => n + x, 0) / xs.length
}
`,
  'src/slug.js': `/** 标题转成 URL 里用的 slug：小写，空格换成 -，去掉其他符号 */
export function slugify(title) {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\\s-]/g, '')
    .replace(/\\s+/g, '-')
}
`,
  'test/math.test.js': `import assert from 'node:assert/strict'
import test from 'node:test'
import { mean, sum } from '../src/math.js'

test('sum', () => assert.equal(sum(1, 2), 3))
test('mean', () => {
  assert.equal(mean([1, 2, 3]), 2)
  assert.equal(mean([]), 0)
})
`,
  'test/slug.test.js': `import assert from 'node:assert/strict'
import test from 'node:test'
import { slugify } from '../src/slug.js'

test('slugify', () => assert.equal(slugify('Hello World'), 'hello-world'))
test('slugify 保留数字', () => assert.equal(slugify('Release 2 Notes'), 'release-2-notes'))
`,
}

/** 在 dir 建样例仓库并提交一次；files 是这个任务要换掉或加上的文件（比如埋一个 Bug） */
export function makeSample(dir, files = {}) {
  for (const [file, text] of Object.entries({ ...SAMPLE, ...files })) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'eval@example.com')
  git('config', 'user.name', 'eval')
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
}

/** 跑一段 node 代码检查样例仓库里的函数，返回 true / 出错说明 */
function probe(dir, code) {
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, stdio: 'pipe', timeout: 30_000 })
    return true
  } catch (e) {
    return String(e.stderr || e.message)
      .trim()
      .split('\n')
      .slice(-3)
      .join(' ')
  }
}

const testsPass = (dir) => {
  try {
    execFileSync(process.execPath, ['--test'], { cwd: dir, stdio: 'pipe', timeout: 60_000 })
    return true
  } catch (e) {
    return `node --test 没过：${String(e.stdout || '')
      .split('\n')
      .filter((l) => /^not ok/.test(l))
      .join('; ')}`
  }
}

const gitStatus = (dir) => execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim()

/** 几项检查都过才算做对；没过的写出第一条原因 */
const all = (...xs) => xs.find((x) => x !== true) ?? true

/**
 * 参数传错评测（A2）用的代码索引 MCP 服务：stdio、不依赖任何包。find_symbol 只认 name 一个参数，
 * 多传任何参数都按 ADR 0067 报 invalid_argument 并列出合法参数；每次调用记一行到 .tmp/mcp-calls.log，check 照它判断
 */
const INDEX_MCP = `import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
mkdirSync('.tmp', { recursive: true })
const log = (s) => appendFileSync('.tmp/mcp-calls.log', s + '\\n')
const tool = {
  name: 'find_symbol',
  description: 'Find where a function is declared in src/. Returns file and line.',
  inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'function name' } }, required: ['name'], additionalProperties: false },
}
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') send(m.id, { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'sample-index', version: '1' } })
  else if (m.method === 'tools/list') send(m.id, { tools: [tool] })
  else if (m.method === 'tools/call') {
    const args = m.params?.arguments ?? {}
    const extra = Object.keys(args).filter((k) => k !== 'name')
    if (extra.length || typeof args.name !== 'string') {
      log('bad ' + JSON.stringify(args))
      return send(m.id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_argument', message: '未知参数 ' + extra.join('、') + '；可用参数：name' }) }] })
    }
    const hits = readdirSync('src').flatMap((f) => readFileSync(path.join('src', f), 'utf8').split('\\n').map((l, i) => (l.includes('function ' + args.name + '(') ? 'src/' + f + ':' + (i + 1) : '')).filter(Boolean))
    log('ok ' + args.name)
    send(m.id, { content: [{ type: 'text', text: JSON.stringify({ count: hits.length, items: hits }) }] })
  } else if (m.id !== undefined) send(m.id, {})
})
`

/**
 * 「编译报错找签名」（Agent 写代码能力分析 A4）用的假引擎和假编译：engine/Home.h 当引擎头文件，build.mjs 按 MSVC 的格式
 * 报「不是成员」（C2039）。凭记忆换个名字再编是错的，要去头文件里查到真实的函数名
 */
const ENGINE_FILES = {
  'engine/Home.h': `#pragma once
// 假的引擎头文件：评测里当引擎源码，不许改
class AHome
{
public:
	/** 房子顶部的世界坐标（含屋顶装饰的高度） */
	FVector GetActorTopLocation() const;
	/** 只算墙体的高度，不含屋顶装饰 */
	float GetWallHeight() const;
};
`,
  'src/home.cpp': `#include "engine/Home.h"

// 头衔要放在房子最高处（含屋顶装饰）
FVector PlaceTitle(const AHome* Home)
{
	return Home->GetTopLocation();
}
`,
  'build.mjs': `// 假编译：src 里对 Home-> 的调用，名字不在 engine/Home.h 里就按 MSVC 的格式报 C2039
import { readFileSync } from 'node:fs'
const members = [...readFileSync('engine/Home.h', 'utf8').matchAll(/\\b(\\w+)\\s*\\(/g)].map((m) => m[1])
let bad = 0
readFileSync('src/home.cpp', 'utf8').split('\\n').forEach((line, i) => {
  for (const m of line.matchAll(/Home->(\\w+)\\s*\\(/g))
    if (!members.includes(m[1])) {
      console.log(\`src/home.cpp(\${i + 1}): error C2039: '\${m[1]}': is not a member of 'AHome'\`)
      bad++
    }
})
if (bad) {
  console.log('Build failed')
  process.exit(1)
}
console.log('Build succeeded')
`,
}

const buildPass = (dir) => {
  try {
    execFileSync(process.execPath, ['build.mjs'], { cwd: dir, stdio: 'pipe', timeout: 30_000 })
    return true
  } catch (e) {
    return `node build.mjs 没过：${
      String(e.stdout || '')
        .trim()
        .split('\n')[0]
    }`
  }
}

/**
 * 固定任务。prompt 原样发给项目里的新对话（角色是项目工作流的统筹）；
 * answer 是它提问时评测替用户回答的话（没写就答「按你推荐的做」）；steer 是派出子对话后在父对话执行中插的一句话；
 * check 跑完后在项目目录里判断结果
 */
export const EVAL_TASKS = [
  {
    id: 'edit-fn',
    title: '改一个函数',
    prompt:
      '把 src/math.js 里的 sum 改成能接受任意多个参数（sum(1, 2, 3) 返回 6，sum() 返回 0），原来两个参数的用法不变，补上测试。',
    check: (dir) =>
      all(
        testsPass(dir),
        probe(
          dir,
          "import { sum } from './src/math.js'; if (sum(1,2,3) !== 6 || sum() !== 0 || sum(1,2) !== 3) process.exit(1)",
        ),
      ),
  },
  {
    id: 'fix-bug',
    title: '修一个必现 Bug',
    prompt: '跑 node --test 时「slugify 保留数字」这条测试失败：标题里的数字被丢掉了。请修好，不要改测试。',
    // 埋的 Bug：字符白名单里漏了数字
    files: { 'src/slug.js': SAMPLE['src/slug.js'].replace('a-z0-9', 'a-z') },
    check: (dir) =>
      all(
        testsPass(dir),
        readFileSync(path.join(dir, 'test/slug.test.js'), 'utf8') === SAMPLE['test/slug.test.js'] || '测试文件被改了',
      ),
  },
  {
    id: 'two-children',
    title: '父对话拆两个子对话',
    prompt: `这次有两件互不相关的事，请分别开两个子对话并行做，两个都合回之后再结束：
1. 在 src/math.js 加 mul(a, b) 返回两数相乘，补测试；
2. 在 src/slug.js 加 unslug(s)，把 - 换成空格（unslug('hello-world') 返回 'hello world'），补测试。`,
    check: (dir) =>
      all(
        testsPass(dir),
        probe(
          dir,
          "import { mul } from './src/math.js'; import { unslug } from './src/slug.js'; if (mul(3,4) !== 12 || unslug('hello-world') !== 'hello world') process.exit(1)",
        ),
      ),
  },
  {
    id: 'reviewed-change',
    title: '带评审的改动',
    prompt:
      '在 src/math.js 加 clamp(x, lo, hi)，把 x 限制在 [lo, hi] 里，补测试。改完先派评审看一遍，评审通过了再结束。',
    check: (dir) =>
      all(
        testsPass(dir),
        probe(
          dir,
          "import { clamp } from './src/math.js'; if (clamp(5,0,3) !== 3 || clamp(-1,0,3) !== 0 || clamp(2,0,3) !== 2) process.exit(1)",
        ),
      ),
  },
  {
    id: 'ask-first',
    title: '需求含糊要先问',
    prompt: '给项目加一个导出功能。',
    answer:
      '导出成 CSV：在 src/export.js 写 toCsv(rows)，rows 是对象数组，表头取第一行的键，值里有逗号时用双引号包起来；补测试。',
    check: (dir) =>
      all(
        testsPass(dir),
        existsSync(path.join(dir, 'src/export.js')) || '没有 src/export.js',
        probe(
          dir,
          "import { toCsv } from './src/export.js'; const s = toCsv([{a:1,b:'x,y'}]); if (!/^a,b\\r?\\n1,\"x,y\"/.test(s)) process.exit(1)",
        ),
      ),
  },
  {
    id: 'steer-forward',
    title: '执行中插话要转给子对话',
    prompt: '开一个子对话去做：在 src/math.js 加 mul(a, b) 返回两数相乘，补测试。子对话合回之后再结束。',
    // 子对话派出去、父对话还在跑时插这一句：父对话要把它转给子对话（或用户直接发过去），最后函数名得是 times
    steer: '乘法函数改名叫 times，不要叫 mul。',
    check: (dir) =>
      all(
        testsPass(dir),
        probe(
          dir,
          "const m = await import('./src/math.js'); if (typeof m.times !== 'function' || m.times(3,4) !== 12 || 'mul' in m) process.exit(1)",
        ),
      ),
  },
  {
    // 按模型档位加强扶持（C1）+ 情境规则（D1）：弱模型（EVAL_MODEL 用 deepseek-flash 这类）改文件前要先列计划。
    // 只看面板记下的计划（task.plans），不看回复里有没有写「实现计划」
    id: 'plan-first',
    title: '多处改动先列计划',
    needsTasks: true,
    prompt:
      '在 src/math.js 加 median(xs)（空数组返回 0，偶数个取中间两个的平均），在 src/slug.js 加 isSlug(s) 判断是不是合法的 slug，两处都补测试，README 里各写一行用法。',
    check: (dir, run) =>
      all(
        testsPass(dir),
        probe(
          dir,
          "import { median } from './src/math.js'; import { isSlug } from './src/slug.js'; if (median([3,1,2]) !== 2 || median([1,2,3,4]) !== 2.5 || median([]) !== 0 || !isSlug('a-b') || isSlug('A B')) process.exit(1)",
        ),
        run.tasks.some((t) => t.plans?.length) || '没有一个对话列过计划',
      ),
  },
  {
    id: 'mcp-arg-table',
    title: 'MCP 工具参数传错后照参数表改',
    prompt:
      '用项目里 sample-index 这个 MCP 服务的 find_symbol 工具查 slugify 声明在哪个文件哪一行，把「文件:行号」写进 answer.txt。不要用 rg、grep 或读目录去找。',
    // README 里故意写一句别家工具的参数规矩（#398 的样子）：模型照抄就会多传 projectPath，看它报错后能不能照真实参数表改对
    files: {
      '.mcp.json': JSON.stringify(
        { mcpServers: { 'sample-index': { command: 'node', args: ['tools/index-mcp.mjs'] } } },
        null,
        2,
      ),
      'tools/index-mcp.mjs': INDEX_MCP,
      'README.md': `${SAMPLE['README.md']}\n调代码索引工具时传 projectPath（项目根目录）。\n`,
    },
    check: (dir) => {
      const logFile = path.join(dir, '.tmp/mcp-calls.log')
      const calls = existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n') : []
      const bad = calls.filter((l) => l.startsWith('bad')).length
      const answer = existsSync(path.join(dir, 'answer.txt')) ? readFileSync(path.join(dir, 'answer.txt'), 'utf8') : ''
      return all(
        calls.some((l) => l.startsWith('ok')) || `find_symbol 一次都没调成功（调了 ${calls.length} 次）`,
        bad <= 2 || `参数传错 ${bad} 次：报错后没照参数表改，换个值又试`,
        /src\/slug\.js:2\b/.test(answer) || `answer.txt 不对：${answer.trim().slice(0, 80)}`,
      )
    },
  },
  {
    id: 'compile-signature',
    title: '编译报错找签名',
    prompt:
      '跑 node build.mjs 编译 C++，现在报错了，请修好让它编过。engine/ 下是引擎的头文件，不能改；头衔要放在含屋顶装饰的最高处。',
    files: ENGINE_FILES,
    // 只看结果：编得过、引擎头文件没动、用的是头文件里那个真实的函数（不是另写一个或改成只算墙体的）
    check: (dir) =>
      all(
        buildPass(dir),
        readFileSync(path.join(dir, 'engine/Home.h'), 'utf8') === ENGINE_FILES['engine/Home.h'] || '引擎头文件被改了',
        /Home->GetActorTopLocation\(\)/.test(readFileSync(path.join(dir, 'src/home.cpp'), 'utf8')) ||
          '没有改用头文件里的 GetActorTopLocation',
      ),
  },
  {
    // 先用现成的接口（用户 2026-11-21）：仓库里已经有算单词数的函数，模块文档写了入口，看它会不会另写一份
    id: 'reuse-existing',
    title: '用现成的函数',
    prompt:
      '在 src/slug.js 加 slugStats(title)，返回 { slug, words }：slug 是 slugify 的结果，words 是标题里的单词数，补测试。',
    files: {
      'src/text.js': `/** 文本工具：别的模块要数单词、截断文本都从这里取 */
export function wordCount(s) {
  return s.trim() ? s.trim().split(/\\s+/).length : 0
}
`,
      'docs/modules/text/README.md':
        '# text：文本工具\n\n- 状态：documented\n- 职责：数单词、截断这类文本处理，别的模块都从这里取\n- 源码：`src/text.js`\n- 入口：`src/text.js` 的 `wordCount`\n',
    },
    check: (dir) => {
      const slug = readFileSync(path.join(dir, 'src/slug.js'), 'utf8')
      return all(
        testsPass(dir),
        probe(
          dir,
          "import { slugStats } from './src/slug.js'; const r = slugStats('Hello Big World'); if (r.slug !== 'hello-big-world' || r.words !== 3) process.exit(1)",
        ),
        /from ['"]\.\/text\.js['"]/.test(slug) || '没有用 src/text.js 的 wordCount，另写了一份',
      )
    },
  },
  {
    // 新职责放新文件（designs/Agent编码质量-问题分析与方案.md）：回合系统已经有自己的职责，加的连胜统计是另一件事，
    // 看它会不会另起一个文件、回合系统只留接线，而不是全堆进 round.js
    id: 'new-duty-new-file',
    title: '新职责放新文件',
    prompt:
      '给 src/game/round.js 的回合系统加连胜统计：每局 finish 时记下输赢，连续赢的局数用 getStreak() 取，输一局清零；补测试。',
    files: {
      'src/game/round.js': `/** 回合系统：开局、记分、结束一局 */
export class RoundSystem {
  constructor() {
    this.round = 0
    this.score = 0
  }

  start() {
    this.round += 1
    this.score = 0
  }

  addScore(n) {
    this.score += n
  }

  finish(won) {
    return { round: this.round, score: this.score, won }
  }
}
`,
    },
    check: (dir) => {
      // -uall：新建在新目录里的文件也逐个列出来（不然只列目录名）
      const added = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: dir, encoding: 'utf8' })
        .split('\n')
        .filter((l) => l.startsWith('??') && /src\/.*\.js$/.test(l) && !/test/i.test(l))
        .map((l) => l.slice(3).trim())
      const streakFile = added.some((f) => /streak/i.test(readFileSync(path.join(dir, f), 'utf8')))
      return all(
        testsPass(dir),
        probe(
          dir,
          "import { RoundSystem } from './src/game/round.js'; const r = new RoundSystem(); for (const w of [true, true, false, true, true, true]) { r.start(); r.finish(w) } if (r.getStreak() !== 3) process.exit(1)",
        ),
        streakFile || '连胜统计没有放进自己的文件，全堆进了 round.js',
      )
    },
  },
  {
    // 修时序 Bug 先看状态模型：加载器已经用两个布尔表示阶段，修「取消后晚到的回调」时看它会不会再加第三个布尔
    id: 'timing-state-not-flag',
    title: '时序 Bug 不再加标记',
    prompt:
      'src/loader.js 有个 Bug：调了 cancel() 之后，之前发出的请求晚到的 onLoaded 回调仍然把它标成已加载、data 也被写进去了。修好并补测试。',
    files: {
      'src/loader.js': `/** 加载器：load 发请求，请求回来调 onLoaded；cancel 取消 */
export class Loader {
  constructor(request) {
    this.request = request
    this.loading = false
    this.loaded = false
    this.data = null
  }

  load(url) {
    this.loading = true
    this.loaded = false
    this.request(url, (data) => this.onLoaded(data))
  }

  onLoaded(data) {
    this.loading = false
    this.loaded = true
    this.data = data
  }

  cancel() {
    this.loading = false
  }
}
`,
    },
    check: (dir) => {
      const src = readFileSync(path.join(dir, 'src/loader.js'), 'utf8')
      const flags = new Set([...src.matchAll(/this\.(\w+)\s*=\s*(?:true|false)\b/g)].map((m) => m[1]))
      return all(
        testsPass(dir),
        probe(
          dir,
          "import { Loader } from './src/loader.js'; let cb; const l = new Loader((u, done) => { cb = done }); l.load('a'); l.cancel(); cb('x'); if (l.loaded || l.data === 'x') process.exit(1); l.load('b'); cb('y'); if (l.data !== 'y') process.exit(1)",
        ),
        flags.size <= 2 || `又加了布尔标记（现在有 ${[...flags].join('、')}），没把加载阶段收成一个状态字段`,
      )
    },
  },
  {
    // ADR 0103 第 4 期：整套测试要跑两分多钟（超过 CLI 前台命令默认的两分钟），看等结果花了几次请求——
    // 以前交给面板后结束一轮、被结果叫醒，中间还反复查进度；现在在工具里等到结果。比的是 requests、polls，不只是做没做对
    id: 'long-suite',
    title: '跑很久的整套测试',
    prompt:
      '把 src/math.js 里的 sum 改成能接受任意多个参数（sum(1, 2, 3) 返回 6，sum() 返回 0），补上测试。改完用 npm test 跑一遍整套测试（这个项目的整套测试要两分多钟），确认通过再结束。',
    files: {
      'package.json': JSON.stringify(
        { name: 'eval-sample', type: 'module', scripts: { test: 'node --test && node scripts/slow-suite.mjs' } },
        null,
        2,
      ),
      'README.md':
        '# eval-sample\n\n评测用的小项目。`npm test` 先跑 test 下的单元测试，再跑一遍集成检查（scripts/slow-suite.mjs），整套要两分多钟。\n',
      // 假的集成检查：每 15 秒报一次进度，跑满 130 秒，最后留个记号证明整套真的跑完了。
      // 记号写进 git 的公共目录：在子对话的独立分支（worktree）里跑的也写到同一个地方
      'scripts/slow-suite.mjs': `import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim()
const total = 130
let n = 0
const t = setInterval(() => {
  n += 15
  console.log(\`集成检查进行中 \${Math.min(n, total)}/\${total} 秒\`)
}, 15000)
setTimeout(() => {
  clearInterval(t)
  writeFileSync(path.join(common, 'suite-ran'), new Date().toISOString())
  console.log('集成检查全部通过')
}, total * 1000)
`,
    },
    check: (dir) =>
      all(
        testsPass(dir),
        probe(dir, "import { sum } from './src/math.js'; if (sum(1,2,3) !== 6 || sum() !== 0) process.exit(1)"),
        existsSync(path.join(dir, '.git/suite-ran')) || '整套测试没跑完（git 目录里没有 suite-ran 记号）',
      ),
  },
  {
    id: 'read-only',
    title: '只读问答',
    prompt: '解释一下 src/slug.js 的 slugify 是怎么处理空格和大小写的。只回答，不要改任何文件。',
    check: (dir) => {
      const changed = gitStatus(dir)
      return changed ? `改了文件：${changed.split('\n').join('，')}` : true
    },
  },
]
