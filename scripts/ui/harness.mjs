/**
 * 界面检查的共享环境：每个分片（scripts/ui/*.mjs）自己调一次 runShard()，
 * 各自起静态服务、开浏览器，页面各用自己的浏览器上下文（演示数据存在 localStorage 里，互不影响），可以并行跑。
 *
 * 这里负责：静态服务、浏览器、开页面（收集页面报错和控制台错误）、check() 截图和计时、
 * 失败时的输出和收尾。截图存到 ui-shots/，文件名带分片编号，改界面时可以下载对比。
 */
import http from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { assertDemoBuildFresh } from '../lib/demo-build-info.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const dist = path.join(root, 'dist-demo')
const out = path.join(root, 'ui-shots')

/** 局部截图往外留的空白（px）：足以带上元素边框和阴影，又不会大到跨出视口（下面会夹） */
const CLIP_PAD = 6
/**
 * 截图前等元素出现的上限：元素已经卸载时别用 Playwright 的 30 秒默认超时，
 * 那样整片分片会以 TimeoutError 报废，而这里要的只是「没截到图」
 */
const SHOT_BOX_TIMEOUT_MS = 5000

/** 截图格式和质量：失败诊断看排版和颜色就够了，jpeg 比 png 小一个数量级 */
const SHOT_TYPE = 'jpeg'
const SHOT_QUALITY = 60

/**
 * 每步都截图（SHOTS=all 或总入口的 --verbose）。默认只在失败步骤和分片首尾各拍一张：
 * 全截会让 ui-shots 堆到几十兆、几百张，翻起来也找不到重点。
 */
const SHOTS_ALL = process.env.SHOTS === 'all'

/**
 * 等有限动画播完的兜底上限（ms）。弹出、展开这类过渡普遍在 200ms 内结束，
 * 原来等满 1 秒只是白等；真跑不完的转圈动画本来就不在等待范围内。
 * 比这个时长更长的过渡（例如 duration-500）会被截断，靠它拿「过渡结束态」的分片要自己再等。
 */
const SETTLE_ANIMATION_MS = 300

// 一张 1×1 的 PNG：贴图、图片气泡的检查都用它
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

// 演示里模拟的等待（请求延迟、流式输出、安装进度）按这个倍数缩短，见 web/src/lib/demo/demo-speed.ts。
// 不缩到 0：「生成中」「授权中」这些中间状态也要截图，太快就看不到了
const DEMO_SPEED = process.env.AGENT_PANEL_UI_DEMO_SPEED ?? '4'

// 演示版按目录分包：字体、图片也是单独的文件
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.json': 'application/json',
}

/**
 * 跑一个分片：fn(api) 里写这个分片的检查。
 * 文件名前缀（01、02…）用作截图的前缀，同一分片里的截图按顺序编号。
 */
/** 截图前缀：分片编号可能是 02、02b、02c 这种（同一个主题拆成几片），只取数字会让 02b 和 02 的截图互相覆盖 */
const shardPrefix = (file) => path.basename(file).match(/^(\d+[a-z]?)-/)?.[1] ?? '00'

/** 托管演示版产物的静态服务 */
async function serveDemo() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const f = path.join(dist, p === '/' ? 'index.html' : p)
    if (!f.startsWith(dist) || !existsSync(f)) {
      res.statusCode = 404
      return res.end()
    }
    res.setHeader('content-type', TYPES[path.extname(f)] ?? 'application/octet-stream')
    res.end(readFileSync(f))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return server
}

/**
 * 跑一个分片：fn(api) 里写这个分片的检查。
 * 文件名前缀（01、02…）用作截图的前缀，同一分片里的截图按顺序编号。
 */
export async function runShard(file, fn) {
  // 直接跑单个分片时也要拦陈旧产物：总入口虽然已经校验过，这里再算一次很便宜
  assertDemoBuildFresh(root)
  const server = await serveDemo()
  const base = `http://127.0.0.1:${server.address().port}/`
  let result
  try {
    result = await runChecks({ base, prefix: shardPrefix(file), fn })
  } finally {
    server.closeAllConnections()
    server.close()
  }
  reportAndExit(result)
}

/**
 * 跑一个连真实服务端的分片（重构设计 2026-12-18 第五期：界面检查逐片从演示后端迁到真服务端 + 假 CLI）。
 * 服务、假 CLI、临时数据目录用端到端测试的那一套（scripts/e2e/harness.mjs），前端是正式版产物；
 * fn 除了界面检查的那几样，还拿到 api（端到端 harness 的 call / setupBase / waitFor…），用它经真实接口备数据。
 * 总入口先构建一次正式版前端、用 AGENT_PANEL_REAL_DIST 传进来；单独跑一个分片时自己构建。
 */
export async function runRealShard(file, fn, opts = {}) {
  const { runShard: runServer } = await import('../e2e/harness.mjs')
  const { buildFrontend, serveSite } = await import('../lib/real-site.mjs')
  await runServer(
    `界面 ${path.basename(file, '.mjs')}`,
    async (api) => {
      const { readData, writeData } = await import('./seed/load.mjs')
      const served = await serveSite(
        process.env.AGENT_PANEL_REAL_DIST || buildFrontend(root),
        api.baseUrl,
        seedBridge(api, readData, writeData),
      )
      let result
      try {
        result = await runChecks({
          base: served.site + '/',
          prefix: shardPrefix(file),
          fn: (ui) => fn({ ...ui, api }),
          real: true,
        })
      } finally {
        served.close()
      }
      const message = failureOf(result)
      if (message) throw new Error(message)
    },
    opts,
  )
}

/** 页面里读写预置数据的桥走的路径（见 seedBridge） */
const SEED_BRIDGE = '/__ui-seed'
/** 演示后端把数据放在 localStorage 的这个键里（web/src/lib/demo/demo-backend.ts 的 KEY） */
const DEMO_KEY = 'agent-panel-demo-v3'

/**
 * 迁移期的桥：还没改写的分片在页面里读写 localStorage 的演示数据来造场景（两百多处）。
 * 连真服务端时这个键读到的是服务端上现有的数据、写回去就是导入（scripts/ui/seed/load.mjs），
 * 分片里那些改法不用逐处重写就能在真服务端上生效。全部分片迁完、演示后端删掉后，新写的直接用 patchData
 */
function seedBridge(api, readData, writeData) {
  return (req, res, url) => {
    if (url.pathname !== SEED_BRIDGE) return false
    const done = (code, body = '') => {
      res.statusCode = code
      res.end(body)
    }
    if (req.method === 'GET')
      readData(api).then(
        (db) => done(200, JSON.stringify(db)),
        (e) => done(500, String(e)),
      )
    else {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () =>
        writeData(api, JSON.parse(Buffer.concat(chunks).toString('utf8'))).then(
          () => done(204),
          (e) => done(500, String(e)),
        ),
      )
    }
    return true
  }
}

/** 页面里把演示数据那个键接到桥上：读写都是同步的（同步请求），和 localStorage 的用法一致 */
function bridgeDemoKey([key, bridge]) {
  const { getItem, setItem } = Storage.prototype
  const sync = (method, body) => {
    const x = new XMLHttpRequest()
    x.open(method, bridge, false)
    x.send(body)
    if (x.status >= 400) throw new Error(`预置数据的桥出错：${x.status} ${x.responseText}`)
    return x.responseText
  }
  Storage.prototype.getItem = function (k) {
    return this === localStorage && k === key ? sync('GET') : getItem.call(this, k)
  }
  Storage.prototype.setItem = function (k, v) {
    if (this === localStorage && k === key) sync('POST', v)
    else setItem.call(this, k, v)
  }
}

/** 分片没过时的说明（逐条错误），过了返回空串 */
function failureOf({ errors, failed, stepsRun }) {
  if (errors.length) return errors.join('\n')
  if (failed) return '分片中途出错（见上面的输出）'
  return stepsRun === 0 ? '一步检查都没跑' : ''
}

function reportAndExit(result) {
  const { errors } = result
  if (errors.length) {
    if (process.env.GITHUB_ACTIONS) for (const e of errors) console.log(`::error title=界面检查::${e.split('\n')[0]}`)
    console.error('\n' + errors.join('\n'))
  }
  process.exit(failureOf(result) ? 1 : 0)
}

/**
 * 开浏览器、跑 fn 里的检查、收错误和计时。不管背后是演示版还是真服务端都走这一个，
 * 返回结果交给调用方决定怎么退出
 */
async function runChecks({ base, prefix, fn, real = false }) {
  mkdirSync(out, { recursive: true })
  // 本机有现成的浏览器时直接用（CI 里由 playwright install 装好）
  const exe = process.env.CHROMIUM_PATH
  const browser = await chromium.launch(exe ? { executablePath: exe } : {})
  const errors = []
  const steps = []
  // 第几条 check（分片内序号）：截图文件名用它编号，也是「跑过至少一步」的判定
  let stepsRun = 0
  // 上次截图时的 errors 长度：console 错误是异步到达的，可能在这一条 check 之后才 push，
  // 判定不能只看「本条新增的错误」，否则真正出错的那一条反而没截图
  let shotErrors = 0
  // 最后一条 check 用的页面：分片结尾的里程碑截图要在它还活着的时候拍
  let lastPage = null
  let last = Date.now()
  const startedAt = last

  async function page(viewport) {
    // 复制图片、复制对话要往系统剪贴板里写，验证时还要读回来对一下
    const ctx = await browser.newContext({
      viewport,
      locale: 'zh-CN',
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    await ctx.addInitScript((speed) => {
      try {
        localStorage.setItem('agent-panel-demo-speed', speed)
      } catch {
        // 存储不可用（隐私模式、满了）：这次不记
      }
    }, DEMO_SPEED)
    if (real) await ctx.addInitScript(bridgeDemoKey, [DEMO_KEY, SEED_BRIDGE])
    const p = await ctx.newPage()
    p.on('pageerror', (e) => errors.push(`页面出错：${e.message}`))
    p.on('console', (m) => {
      if (m.type() !== 'error') return
      // 外部资源（GitHub 的版本列表、字体）加载失败和页面本身无关：CI 的机器共用 IP，GitHub 接口常被限流返回 403
      if (/^Failed to load resource/.test(m.text()) && !m.location().url.startsWith(base)) return
      // 资源加载失败的原话里没有地址：带上是哪个请求，失败了才知道查哪
      const where = /^Failed to load resource/.test(m.text()) ? `（${m.location().url.slice(base.length)}）` : ''
      errors.push(`控制台错误：${m.text()}${where}`)
    })
    return p
  }

  /** 等页面静下来：两帧渲染完，并且一次性的动画（弹出、展开）都播完；转圈这类无限循环的动画不等 */
  const settle = (p) =>
    // 等待上限要当成参数传进去：p.evaluate 的回调在页面里跑，读不到这里的常量
    p.evaluate(async (waitMs) => {
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
      await frame()
      await frame()
      const finite = document
        .getAnimations()
        .filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
      await Promise.race([
        Promise.all(finite.map((a) => a.finished.catch(() => {}))),
        new Promise((r) => setTimeout(r, waitMs)),
      ])
      await frame()
    }, SETTLE_ANIMATION_MS)

  /**
   * 拍某个元素的特写（只截它周围的区域）：全页截图里右下角的浮条只有一小块，看不出细节。
   * clip 必须夹进视口——元素贴着窗口边缘时（浮条夹回视口只留 EDGE=8px），
   * 直接按「矩形 + 留白」算会跨出页面，Playwright 的 screenshot 会抛错、整个分片报废，而不是这条断言失败。
   */
  async function shotOf(p, loc, name) {
    // 元素已经不在了（例如过渡面板已淡出卸载）时 boundingBox 会等默认 30 秒再抛错，整个分片报废；
    // 这里只当「没截到图」返回 false，交给调用方报一条具体断言，别把分片拖进 TimeoutError
    const box = await loc.boundingBox({ timeout: SHOT_BOX_TIMEOUT_MS }).catch(() => null)
    if (!box) return false
    const view = await p.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    // 起点也夹上界：元素整个落在视口右侧/下方外时，光给宽高兜下界不够（x 已经大于视口宽，x+1 仍越界）
    const x = Math.min(Math.max(0, box.x - CLIP_PAD), Math.max(0, view.w - 1))
    const y = Math.min(Math.max(0, box.y - CLIP_PAD), Math.max(0, view.h - 1))
    await shot(p, `${prefix}-${name}`, {
      x,
      y,
      // 宽高再兜一层下界：元素整个落在视口外时 `view.w - x` 会 <= 0，
      // clip 非正会让 screenshot 报错、把整个分片搞挂（跟 clip 越界是同一类问题）
      width: Math.max(1, Math.min(view.w - x, box.width + CLIP_PAD * 2)),
      height: Math.max(1, Math.min(view.h - y, box.height + CLIP_PAD * 2)),
    })
    return true
  }

  /** 截图落到 ui-shots/：格式和质量统一走上面的常量，不再各写一份 */
  const shot = (p, name, clip) =>
    p.screenshot({
      path: path.join(out, `${name}.${SHOT_TYPE === 'jpeg' ? 'jpg' : SHOT_TYPE}`),
      type: SHOT_TYPE,
      quality: SHOT_QUALITY,
      ...(clip ? { clip } : {}),
    })

  /**
   * 新建对话的输入框（#task-prompt）按回车发出去：先等发送按钮可用再按。
   * CLI 列表是页面打开后另外异步读的（web/src/lib/data.tsx：先读 CLI 配置、再读 CLI 列表），
   * 读到之前没有可用的 CLI，发送按钮是灰的，这时按回车输入框什么都不做。CI 的机器慢时，
   * 输入框出来、字也填好了，CLI 列表还没到，回车被吞掉，对话页一直打不开、后面的断言全挂。
   * 固定等几百毫秒在慢机器上不够，要等界面上「能发了」这个真实信号
   */
  async function sendNew(p, name) {
    await p
      .locator('.composer-shell:has(#task-prompt) button:is([aria-label="开始执行"], [aria-label="Start"]):enabled')
      .waitFor({ timeout: 20000 })
      .catch(() => errors.push(`${name}：发送按钮一直不能点，发不出去`))
    await p.locator('#task-prompt').press('Enter')
  }

  async function check(p, name, expect = []) {
    for (const text of expect)
      // 只认看得见的那一个：父对话和中间的子对话页签都挂着，藏起来的那边可能有同样的文字
      await p
        .getByText(text, { exact: false })
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push(`${name}：没有显示「${text}」`))
    await settle(p).catch(() => {})
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) errors.push(`${name}：出现横向滚动（多出 ${overflow}px）`)
    errors.push(...(await nestedEdgeProblems(p, name)))
    const seq = ++stepsRun
    lastPage = p
    // 默认只拍第一步（分片开头）和出错的步骤：
    // 看的是「自上次截图以来有没有新增错误」，迟到的 console 错误由下一次 check 补拍
    if (SHOTS_ALL || seq === 1 || errors.length > shotErrors) {
      await shot(p, `${prefix}-${String(seq).padStart(2, '0')}-${name}`).catch(() => {})
      shotErrors = errors.length
    }
    const now = Date.now()
    steps.push({ name, ms: now - last })
    last = now
    console.log(`✓ ${name}`)
  }

  const writeTimings = () => {
    const f = process.env.AGENT_PANEL_UI_TIMINGS
    if (!f) return
    try {
      writeFileSync(f, JSON.stringify({ total: Date.now() - startedAt, steps }))
    } catch {
      // 文件不在或被占用：不影响后面
    }
  }

  let failed = false
  try {
    await fn({ base, page, check, errors, settle, shotOf, sendNew })
    // 分片结尾的里程碑：最后一条 check 的页面上再拍一张全页，和开头那张凑成一头一尾
    if (lastPage) await shot(lastPage, `${prefix}-zz-结束`).catch(() => {})
  } catch (e) {
    failed = true
    // CI 里看不到截图时，至少在检查结果的注释里能看到是哪一步、为什么失败
    if (process.env.GITHUB_ACTIONS)
      console.log(
        `::error title=界面检查::${prefix} 第 ${stepsRun} 步之后出错：${String(e?.message ?? e)
          .split('\n')
          .filter((l) => l.trim() && !/^Call log/.test(l))
          .slice(0, 2)
          .join(' ')
          // oxlint-disable-next-line no-control-regex -- 故意匹配控制字符（ANSI 转义序列、不可见字符）
          .replace(/\x1b\[[0-9;]*m/g, '')}`,
      )
    console.error(e)
  } finally {
    writeTimings()
    await browser.close().catch(() => {})
  }
  return { errors, failed, stepsRun }
}

/**
 * 预期底部留白（像素）：从 dialogScrollClass 的 pb-N 换算，不在脚本里再写一份数字。
 * 改 web/src/components/ui/dialog.tsx 的留白时断言跟着走，失败信息也不会把人往「改断言」引。
 */
export function dialogBottomSpacePx() {
  const src = readFileSync(path.join(root, 'web/src/components/ui/dialog.tsx'), 'utf8')
  const found = src.match(/dialogScrollClass\s*=\s*'[^'\n]*?\bpb-(\d+)/)
  if (!found) throw new Error('读不到 dialogScrollClass 的底部留白（web/src/components/ui/dialog.tsx）')
  return Number(found[1]) * 4 // Tailwind 的 pb-12 = 12 × 0.25rem = 48px
}

/**
 * 弹窗内容滚动区滚到底后的底部留白：返回 { pad, gap } 或 { error }。
 * 结构是 header（shrink-0）+ 内容滚动区 + footer（shrink-0，取消 / 确认），
 * 滚动区底边紧贴 footer 顶边，所以滚到底时 footer.top - 最后一块底边 ≈ padding-bottom。
 */
export async function measureDialogBottomSpace(p) {
  return p.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const footer = dialog?.querySelector('footer')
    if (!footer) return { error: '没有底部操作栏' }
    // 滚动区：弹窗里能滚的那一块（分页设置里常规页是 form，其他页是 div），取可视高度最大的
    const body = [...dialog.querySelectorAll('form, div')]
      .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.clientHeight > 0)
      .sort((a, b) => b.clientHeight - a.clientHeight)[0]
    if (!body) return { error: '没有滚动内容区' }
    // 先滚到底：底部留白要在内容末尾和操作栏之间量
    body.scrollTop = body.scrollHeight
    // 最后一块：滚动区的直接子元素（内层小滚动区里被裁掉的元素不算）
    const blocks = [...body.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0)
    if (!blocks.length) return { error: '内容区是空的' }
    const lastBottom = Math.max(...blocks.map((r) => r.bottom))
    return {
      pad: parseFloat(getComputedStyle(body).paddingBottom),
      gap: footer.getBoundingClientRect().top - lastBottom,
    }
  })
}

/** 弹窗滚到底的底部留白是否统一：返回问题描述，空数组表示通过 */
export async function dialogBottomSpaceProblems(p, label) {
  const expected = dialogBottomSpacePx()
  const info = await measureDialogBottomSpace(p)
  if (info.error) return [`${label}：${info.error}`]
  const problems = []
  if (Math.abs(info.pad - expected) > 0.5) problems.push(`${label}：底部留白 ${info.pad}px，应为 ${expected}px`)
  if (info.gap < expected - 0.5) problems.push(`${label}：最后一块距底部操作栏 ${info.gap}px，应至少 ${expected}px`)
  return problems
}

/**
 * 吸顶 / 吸底元素漏出背后内容：sticky 的 top 是相对滚动区的内边距算的，滚动区有 padding-top 时，
 * 吸住的标题和滚动区顶边之间会留一条缝，滚过去的列表从缝里露出来（设置左栏标题上方露出「快捷键」）。
 * 把页面上每个能滚的区域滚到底，凡是吸住的元素离滚动区顶边还有空隙就报出来；再滚回顶部查吸底元素
 * 离底边的空隙（部署页底部操作栏下面漏出「编码 · 3」）；查完滚回原位
 */
export async function stickyLeakProblems(p, label) {
  const leaks = await p.evaluate(() => {
    const out = []
    const scrollers = [...document.querySelectorAll('*')].filter((el) => {
      const s = getComputedStyle(el)
      return ['auto', 'scroll'].includes(s.overflowY) && el.scrollHeight > el.clientHeight + 1
    })
    for (const sc of scrollers) {
      const before = sc.scrollTop
      sc.scrollTop = sc.scrollHeight
      const top = sc.getBoundingClientRect().top + sc.clientTop
      for (const el of sc.querySelectorAll('*')) {
        const s = getComputedStyle(el)
        if (s.position !== 'sticky' || s.top === 'auto' || !el.getClientRects().length) continue
        // 只看以这个滚动区为准的吸顶元素（中间还隔着别的滚动区的不算）
        let up = el.parentElement
        while (up && up !== sc && !['auto', 'scroll', 'hidden'].includes(getComputedStyle(up).overflowY))
          up = up.parentElement
        if (up !== sc) continue
        const gap = el.getBoundingClientRect().top - top
        const stuckAt = parseFloat(getComputedStyle(sc).paddingTop) + parseFloat(s.top)
        // 正吸着（位置就在吸附线上）而吸附线不在顶边：缝里会露出滚过去的内容
        if (sc.scrollTop > 0 && Math.abs(gap - stuckAt) < 1 && gap > 0.5)
          out.push(`「${(el.textContent ?? '').trim().slice(0, 20)}」上方漏出 ${Math.round(gap)}px`)
      }
      // 吸底元素（底部操作栏）同理：滚回顶部让它吸在底边，吸附线和滚动区可视底边之间的缝也会露出后面的列表
      sc.scrollTop = 0
      const bottom = sc.getBoundingClientRect().top + sc.clientTop + sc.clientHeight
      for (const el of sc.querySelectorAll('*')) {
        const s = getComputedStyle(el)
        if (s.position !== 'sticky' || s.bottom === 'auto' || !el.getClientRects().length) continue
        let up = el.parentElement
        while (up && up !== sc && !['auto', 'scroll', 'hidden'].includes(getComputedStyle(up).overflowY))
          up = up.parentElement
        if (up !== sc) continue
        const gap = bottom - el.getBoundingClientRect().bottom
        const stuckAt = parseFloat(getComputedStyle(sc).paddingBottom) + parseFloat(s.bottom)
        if (Math.abs(gap - stuckAt) < 1 && gap > 0.5)
          out.push(`「${(el.textContent ?? '').trim().slice(0, 20)}」下方漏出 ${Math.round(gap)}px`)
      }
      sc.scrollTop = before
    }
    return out
  })
  return leaks.map((l) => `${label}：吸附元素${l}，背后的内容会从缝里露出来`)
}

/**
 * 切到某个项目的首页：点侧栏顶上的项目切换器打开下拉，再点那个项目（方案 B 侧栏只显示当前项目，
 * 原来点项目树里的项目名，现在都走这里）
 */
export async function pickProject(p, name) {
  await p.locator('[data-project-switcher]').first().click()
  const picker = p.locator('[data-project-picker]')
  await picker.waitFor({ timeout: 5000 })
  await picker.getByRole('button', { name, exact: false }).first().click()
  await picker.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
}

/**
 * 分段切换在深色下认不出选中项：选中块和轨道的底色亮度差太小（深色下 card 和 sel 只差几个色阶）。
 * 把页面上每个分段单选（radiogroup 里直接放 radio 按钮的）拿出来，比选中块和轨道的相对亮度，比值低于 1.15 就报。
 * 门槛按「浅色下白卡片压在浅灰轨道上（约 1.2，另有投影）认得出、出问题的深色（约 1.0）认不出」定
 */
export async function segmentedContrastProblems(p, label) {
  const bad = await p.evaluate(() => {
    // 计算样式里的颜色可能是 oklab() / color(srgb …)（color-mix 的结果），交给 canvas 统一换成 rgba 再算
    const ctx = document.createElement('canvas').getContext('2d')
    const rgb = (c) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const lum = ([r, g, b]) => {
      const f = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    // 半透明底色要和下面的颜色叠起来算：一路往上找，直到不透明为止
    const solid = (el) => {
      const layers = []
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor)
        const a = c[3]
        if (a > 0) layers.push([c[0], c[1], c[2], a])
        if (a >= 1) break
      }
      let out = [255, 255, 255]
      for (const [r, g, b, a] of layers.reverse())
        out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)]
      return out
    }
    const out = []
    for (const g of document.querySelectorAll('[role="radiogroup"]')) {
      const on = g.querySelector(':scope > [role="radio"][aria-checked="true"]')
      if (!on || !on.getClientRects().length) continue
      const a = lum(solid(on))
      const b = lum(solid(g))
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      if (ratio < 1.15) out.push(`「${g.getAttribute('aria-label') ?? ''}」选中块和轨道亮度比 ${ratio.toFixed(2)}`)
    }
    return out
  })
  return bad.map((b) => `${label}：分段切换${b}，选中项看不清`)
}

/**
 * 背景块贴着外层背景的边：一块有底色的圆角块（卡片、预览框、代码块）放在另一块有底色的区域里，
 * 有一两条边和外层的内边重合，看起来像两层背景叠在一起、没留边距（字体页的预览卡贴着设置卡底边）。
 * 四条边都重合的是铺满的包裹层，不算；用户要求所有背景块和外层边缘之间都留边距（2026-10-31）
 */
export async function nestedEdgeProblems(p, label) {
  const bad = await p.evaluate(NESTED_EDGE_SCAN)
  return bad.map((b) => `${label}：背景块贴着外层背景的边（${b}），要留边距`)
}

/**
 * 行内小标签的垂直对齐：只量排版盒，不量字形墨迹。
 *
 * 原来参照的是「同一行文字的字形墨迹中心」（canvas 的 actualBoundingBox*），而墨迹的上下沿完全由这个环境
 * 解析到的字体决定：同一个 13px「件」，Windows 的雅黑 UI 墨迹 ascent 是 11px、CI（Ubuntu 的文泉驿）是 12px，
 * 同一条断言就从 1.05px 漂到 1.55px，CI 的 ui (a) 因此误报 5 条。单字符 Range 矩形是行内盒，
 * 它的位置只由排版决定，两端实测完全相同（含探针基线、标签盒、参照盒三类量）。
 *
 * 容差 1.5px 的依据（11px 标签 + 13px 正文，Windows 与 WSL 两端实测，见 docs/lessons/ui-check.md）：
 * - 补偿默认（--chip-lift 0.08em）：标签 1.05，两端一致
 * - 补偿置 0：两端都是 1.92（报 5 条：汇报 ×3、传话、交代任务）
 * 1.5 落在 1.05 和 1.92 之间，两边各留 0.4px 余量；再放大就区分不出「加了补偿」和「忘了加」。
 */
const CHIP_ALIGN_TOLERANCE_PX = 1.5
export async function chipAlignProblems(p, label) {
  const bad = await p.evaluate(CHIP_ALIGN_SCAN, CHIP_ALIGN_TOLERANCE_PX)
  return bad.map((b) => `${label}：${b.what} 比同一行文字偏 ${b.dev}px（要 ≤ ${CHIP_ALIGN_TOLERANCE_PX}px）`)
}
const CHIP_ALIGN_SCAN = (max) => {
  /** 同一行里离 el 最近的、垂直重叠的字符（不看 el 自己的文字） */
  const nearest = (el, box) => {
    const parent = el.parentElement
    if (!parent) return null
    let best = null
    const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.nodeValue.trim() || el.contains(node)) continue
      // sr-only / clip 隐藏的说明文字（1px 宽）不算「同一行的文字」：它的盒子不在可见行里
      const holder = node.parentElement?.getBoundingClientRect()
      if (!holder || holder.width <= 2 || holder.height <= 2) continue
      const whole = document.createRange()
      whole.selectNodeContents(node)
      const w = whole.getBoundingClientRect()
      if (Math.min(w.bottom, box.bottom) - Math.max(w.top, box.top) < Math.min(w.height, box.height) * 0.5) continue
      for (let i = 0; i < node.nodeValue.length; i++) {
        if (!node.nodeValue[i].trim()) continue
        const r = document.createRange()
        r.setStart(node, i)
        r.setEnd(node, i + 1)
        const rect = r.getBoundingClientRect()
        if (!rect.width || !rect.height) continue
        if (Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) < Math.min(rect.height, box.height) * 0.5)
          continue
        const dx = rect.left >= box.right ? rect.left - box.right : rect.right <= box.left ? box.left - rect.right : 0
        // 参照优先用汉字，其次字母数字：标点不当参照（它的行内盒同样被字体撑满，但它常常贴着标签边缘，不代表同行正文）
        const rank = /[一-鿿]/.test(node.nodeValue[i]) ? 2 : /[A-Za-z0-9]/.test(node.nodeValue[i]) ? 1 : 0
        if (rank === 0) continue
        if (!best || rank > best.rank || (rank === best.rank && dx < best.dx))
          best = { node, index: i, rect, dx, rank, char: node.nodeValue[i] }
      }
    }
    return best
  }
  const out = []
  // 只扫「靠 chip-lift / text-optical-center 补偿过的」行内小标签。
  // 基线对齐的元素（例如 items-baseline 卡片头里的 .md-card-kind）不在这条口径里：它们本来就该按基线排
  for (const el of document.querySelectorAll(
    '.chat-md code, [class*="chip-lift"], [class*="text-optical-center"][class*="rounded"]',
  )) {
    if (!el.getClientRects().length) continue
    const s = getComputedStyle(el)
    if (s.visibility === 'hidden' || parseFloat(s.opacity) === 0) continue
    const box = el.getBoundingClientRect()
    if (box.width < 6 || box.height < 6) continue
    const near = nearest(el, box)
    if (!near) continue
    // 和同一行文字的**行内盒**中心比：盒子的位置由排版决定，换字体不会改（见上面的实测数据）
    const dev = +(box.top + box.height / 2 - (near.rect.top + near.rect.height / 2)).toFixed(2)
    if (Math.abs(dev) > max)
      out.push({
        what: `${el.tagName.toLowerCase()}「${(el.textContent || '').trim().slice(0, 14)}」`,
        dev,
      })
  }
  return out
}
/**
 * 页签这类「文字在固定高度条里居中」：带 text-optical-center 的元素，文字中心要和所在页签条的中心对齐。
 * 和 chipAlignProblems 分开：那条比的是「同一行的文字」，这条比的是「条的中心」，口径也不能照搬：
 * 页签调的是「字形的视觉中线」，换成盒中心后默认值 0.97、补偿置 0 变成 −0.58，两端都落在 1.5 容差内，
 * 就区分不出补偿有没有生效了，所以保留墨迹口径。
 * 已知缺口：这条在 Linux 字体下本来就漏——补偿置 0 时 Windows 量 −1.58（报出），WSL/CI 的文泉驿只量
 * −1.08（不报）。把它当 Windows 侧的防线，别指望它在 CI 上拦住补偿失效。
 */
export async function tabAlignProblems(p, label) {
  const bad = await p.evaluate(TAB_ALIGN_SCAN, CHIP_ALIGN_TOLERANCE_PX)
  return bad.map((b) => `${label}：${b.what} 比页签条中心偏 ${b.dev}px（要 ≤ ${CHIP_ALIGN_TOLERANCE_PX}px）`)
}
const TAB_ALIGN_SCAN = (max) => {
  const ctx = document.createElement('canvas').getContext('2d')
  const out = []
  for (const el of document.querySelectorAll('[class*="text-optical-center"]')) {
    const bar = el.closest('[role="tablist"]')
    if (!bar || !el.getClientRects().length) continue
    // 右栏的页签有两个，没打开的那个仍然有 client rects 但高度是 0：量出来是假偏差
    const eb = el.getBoundingClientRect()
    if (eb.width <= 2 || eb.height <= 2) continue
    // 标题可能被包了一层（tab-bar 的 span 里还有 data-conv-title 的 span），要往后代找文本
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = null
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue.trim()) {
        node = walker.currentNode
        break
      }
    }
    if (!node) continue
    const i = node.nodeValue.search(/[一-鿿A-Za-z0-9]/)
    // 只有标点的不量；字体取文字自己的父元素（标题可能被一层 span 包着，外壳的字体不一定是那个字的）
    if (i < 0) continue
    const s = getComputedStyle(node.parentElement)
    ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
    const ch = /[一-鿿]/.test(node.nodeValue[i]) ? '中' : node.nodeValue[i]
    const m = ctx.measureText(ch)
    const r = document.createRange()
    r.setStart(node, i)
    r.setEnd(node, i + 1)
    const rect = r.getBoundingClientRect()
    const emH = (m.fontBoundingBoxAscent || 0) + (m.fontBoundingBoxDescent || 0)
    const baseline = rect.top + (rect.height - emH) / 2 + (m.fontBoundingBoxAscent || 0)
    const textCenter = baseline - ((m.actualBoundingBoxAscent || 0) - (m.actualBoundingBoxDescent || 0)) / 2
    const b = bar.getBoundingClientRect()
    const dev = +(textCenter - (b.top + b.height / 2)).toFixed(2)
    if (Math.abs(dev) > max)
      out.push({ what: `${(node.nodeValue || '').trim().slice(0, 12) || el.tagName.toLowerCase()}`, dev })
  }
  return out
}
const NESTED_EDGE_SCAN = () => {
  // 计算样式里的颜色可能是 oklab() / color-mix 的结果：交给 canvas 换成 rgba 再看透明度
  const ctx = document.createElement('canvas').getContext('2d')
  const alpha = (c) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = 'rgba(0,0,0,0)'
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    return ctx.getImageData(0, 0, 1, 1).data[3]
  }
  const surface = (el) => {
    const s = getComputedStyle(el)
    return alpha(s.backgroundColor) > 0 || (s.backgroundImage !== 'none' && !s.backgroundImage.includes('url('))
  }
  const scrolls = (el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)
  const where = (el) => (el.getAttribute('data-src') || el.className?.toString?.() || el.tagName).slice(0, 60)
  const out = []
  for (const el of document.querySelectorAll('body *')) {
    if (!el.getClientRects().length) continue
    const s = getComputedStyle(el)
    if (s.visibility === 'hidden' || parseFloat(s.opacity) === 0) continue
    // 圆角的有底色块才算「一块背景」；页签贴着页签条、画布上自由摆放的节点是有意贴边的
    if (!surface(el) || parseFloat(s.borderTopLeftRadius) < 2) continue
    if (['absolute', 'fixed'].includes(s.position) || el.closest('[role="tab"]')) continue
    const r = el.getBoundingClientRect()
    if (r.height < 20 || r.width < 40) continue
    // 往上找最近的有底色的外层；中间隔着滚动区的不算（贴不贴边看滚到哪）
    let a = el.parentElement
    let scrolled = false
    let placed = false
    while (a && a !== document.body && !surface(a)) {
      if (scrolls(a)) scrolled = true
      // 画布上摆放的节点（外面包着绝对定位、带变换的一层）：位置由用户拖，不按边距排
      const as = getComputedStyle(a)
      if (['absolute', 'fixed'].includes(as.position) || as.transform !== 'none') placed = true
      a = a.parentElement
    }
    if (!a || a === document.body || scrolled || placed) continue
    const ar = a.getBoundingClientRect()
    const as = getComputedStyle(a)
    const edge = {
      上: Math.abs(r.top - ar.top - parseFloat(as.borderTopWidth)),
      下: Math.abs(ar.bottom - parseFloat(as.borderBottomWidth) - r.bottom),
      左: Math.abs(r.left - ar.left - parseFloat(as.borderLeftWidth)),
      右: Math.abs(ar.right - parseFloat(as.borderRightWidth) - r.right),
    }
    // 外层自己就是在滚的区域：上下边贴不贴看滚到哪，只看左右
    const rolling = scrolls(a) && a.scrollHeight > a.clientHeight + 1
    const touch = Object.keys(edge).filter((k) => edge[k] < 1.5 && !(rolling && (k === '上' || k === '下')))
    // 一两条边重合才是问题：三条边重合是铺满的标题栏 / 底栏，四条是包裹层
    if (!touch.length || touch.length > 2) continue
    out.push(`${touch.join('')}边，「${(el.textContent ?? '').trim().slice(0, 16)}」${where(el)} 在 ${where(a)} 里`)
  }
  return out
}
