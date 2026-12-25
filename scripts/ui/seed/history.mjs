/**
 * 「从以前的对话里找」的预置数据：「运营后台」以前的几个对话（用户纠正过 Agent 的话都在里面），和假供应商照着这些话给的回答。
 * 一句话配一条回答（SAID 的 find），整理时谁和谁一样、相反、写在哪也按标题写死（SORT）：
 * 页面上每一组、每一种提示都有东西可看
 */
import { FIND_HEAD, SORT_HEAD } from '../../../shared/knowledge/history/heads.ts'

const DAY = 86_400_000

/** 项目说明里已经写着的规矩：有一条要认出来「已经写了」，有一条和用户说的正好相反 */
export const RULES_MD = `# 运营后台 · 约定

- 表格列宽用百分比，不写死像素，窄屏时才不会横向滚动。
- 弹窗里的保存按钮放在左下角，和取消按钮分开。
`

/** 每个对话：标题、几天前、一问一改。edit 是说完以后 Agent 改的文件，run 是跑的命令 */
const TALKS = [
  {
    title: '订单列表加导出按钮',
    days: 12,
    said: [
      {
        text: '导出按钮点了没反应，后来才知道是接口报错了。接口失败一定要弹出来告诉我原因，别悄悄吞掉',
        edit: ['src/orders/export.ts'],
        find: {
          kind: 'rule',
          quote: '接口失败一定要弹出来告诉我原因，别悄悄吞掉',
          title: '接口请求失败要弹出原因，不能悄悄吞掉',
          rule: '所有点了按钮才发的请求都算；提示里写服务端返回的原话。',
          paths: ['src/orders/'],
        },
      },
      {
        text: '列宽别写死像素，说过了用百分比',
        edit: ['src/orders/OrderTable.tsx'],
        find: { kind: 'rule', title: '表格列宽用百分比，不写死像素', paths: ['src/orders/OrderTable.tsx'] },
      },
      { text: '好，继续', edit: [] },
      {
        text: '导出的文件名要带上日期，不然分不清是哪天的',
        edit: ['src/orders/export.ts'],
        find: { kind: 'rule', title: '导出的文件名带上日期', paths: ['src/orders/export.ts'] },
      },
    ],
  },
  {
    title: '退款审核页改版',
    days: 9,
    said: [
      {
        text: '怎么又是失败了没提示？上次导出那里就说过',
        edit: ['src/refund/review.ts'],
        find: { kind: 'rule', title: '请求失败必须提示用户', paths: ['src/refund/review.ts'] },
      },
      {
        text: '审核页的「通过」按钮放右边，「驳回」放左边，不要再换了',
        edit: ['src/refund/ReviewBar.tsx'],
        find: {
          kind: 'place',
          quote: '「通过」按钮放右边，「驳回」放左边',
          title: '退款审核页「通过」在右、「驳回」在左',
          paths: ['src/refund/ReviewBar.tsx'],
        },
      },
      {
        text: '这个版本先别上批量退款，下个版本再说',
        edit: [],
        find: { kind: 'once', title: '这个版本先不上批量退款' },
      },
    ],
  },
  {
    title: '本地起不来后台服务',
    days: 6,
    said: [
      {
        text: '后台的接口服务要先跑 pnpm mock:api 才起得来，端口是 7001',
        run: ['pnpm mock:api'],
        find: {
          kind: 'fact',
          title: '本地接口服务用 pnpm mock:api 起，端口 7001',
          rule: '不先起它，页面会一直转圈。',
          expKind: 'run',
          keywords: ['本地接口', '起服务', '7001'],
        },
      },
      {
        text: '跑测试别用 pnpm test 全量跑，太慢了，只跑改到的那个文件',
        run: ['pnpm test'],
        find: {
          kind: 'rule',
          title: '跑测试只跑改到的那个文件，不跑全量',
          rule: '全量交给 CI。',
          commands: ['pnpm test'],
        },
      },
      {
        text: '怎么又让我手动确认一遍，刚才不是点过允许了吗',
        find: { kind: 'panel', title: '点过允许的命令又弹授权', who: '面板的授权弹窗' },
      },
    ],
  },
  {
    title: '商品编辑弹窗',
    days: 3,
    said: [
      {
        text: '保存按钮放右下角，跟别的弹窗一样',
        edit: ['src/goods/EditModal.tsx'],
        find: { kind: 'rule', title: '弹窗的保存按钮放右下角', paths: ['src/goods/'] },
      },
      {
        text: '提交前跑一下 pnpm lint，别让我在 CI 上才看到报错',
        run: ['pnpm lint'],
        find: { kind: 'rule', title: '提交前先跑 pnpm lint', commands: ['pnpm lint'] },
      },
      {
        text: '金额一律显示两位小数，后台传的是分',
        edit: ['src/goods/price.ts'],
        find: { kind: 'rule', title: '金额按分存、显示成两位小数的元', paths: ['src/goods/price.ts'] },
      },
      {
        text: '测试还是全量跑吧，上次漏了一个',
        run: ['pnpm test'],
        find: { kind: 'rule', title: '跑测试要跑全量', commands: ['pnpm test'] },
      },
    ],
  },
]

/** 上面改过的文件：放进项目里，不然会被当成已经删掉的。这一个故意不放，看「文件不在了」怎么标 */
const MOVED = 'src/refund/ReviewBar.tsx'
export const TALK_FILES = [...new Set(TALKS.flatMap((x) => x.said.flatMap((s) => s.edit ?? [])))].filter(
  (f) => f !== MOVED,
)

/** 整理时的判断：标题 → 和哪条一样 / 相反（标题），或者写在 / 相反于哪一段（原文里有的几个字） */
const SORT = {
  请求失败必须提示用户: { same: '接口请求失败要弹出原因，不能悄悄吞掉' },
  '跑测试只跑改到的那个文件，不跑全量': { opposite: '跑测试要跑全量' },
  '表格列宽用百分比，不写死像素': { known: '表格列宽用百分比' },
  弹窗的保存按钮放右下角: { against: '保存按钮放在左下角' },
}

const at = (days, minutes) => new Date(Date.now() - days * DAY + minutes * 60_000).toISOString()

/** 一个对话的任务文件：照预置数据里现成的一个改，消息换成上面这些 */
function talkTask(base, talk, n) {
  const id = `history-${n}`
  const messages = talk.said.flatMap((s, i) => [
    { id: `${id}-u${i}`, role: 'user', at: at(talk.days, i * 10), text: s.text, tools: [] },
    {
      id: `${id}-a${i}`,
      role: 'agent',
      at: at(talk.days, i * 10 + 5),
      text: '改好了。',
      tools: [
        ...(s.edit ?? []).map((label) => ({ kind: 'edit', label })),
        ...(s.run ?? []).map((label) => ({ kind: 'run', label })),
      ],
    },
  ])
  const when = { createdAt: at(talk.days, 0), updatedAt: at(talk.days, 60) }
  return { ...structuredClone(base), id, title: talk.title, messages, ...when }
}

/** 装预置数据时加进去（seedDemo 的 patch）：对话都放在 projectId 里，以前那个对话拿掉，数得清看了几个 */
export function addTalks(db, projectId) {
  const base = db.tasks.find((t) => t.projectId === projectId && !t.parentTaskId)
  db.tasks = db.tasks.filter((t) => t.projectId !== projectId)
  db.tasks.push(...TALKS.map((talk, i) => talkTask(base, talk, i + 1)))
}
export const TALK_COUNT = TALKS.length

const block = (items) => '```json\n' + JSON.stringify({ items }) + '\n```'

function findReply(input) {
  const items = [...input.matchAll(/^\[(w\d+)\] \S+ 用户说：(.*)$/gm)].flatMap(([, key, text]) => {
    const found = TALKS.flatMap((x) => x.said).find((s) => s.text === text)?.find
    return found ? [{ words: [key], quote: text, ...found }] : []
  })
  return block(items)
}

function sortReply(input) {
  const rows = [...input.matchAll(/^- ([NER]\d+)｜(.*)$/gm)].map(([, key, text]) => ({ key, text }))
  const keyOf = (text, kinds) => rows.find((r) => kinds.includes(r.key[0]) && r.text.includes(text))?.key ?? ''
  return block(
    rows
      .filter((r) => r.key.startsWith('N'))
      .flatMap((r) => {
        const rule = Object.entries(SORT).find(([title]) => r.text.includes(`｜${title}`))?.[1]
        if (!rule) return []
        const item = (t) => (t ? keyOf(`｜${t}`, 'NE') : '')
        const written = (t) => (t ? keyOf(t, 'R') : '')
        return [
          {
            id: r.key,
            same: item(rule.same),
            opposite: item(rule.opposite),
            known: written(rule.known),
            against: written(rule.against),
          },
        ]
      }),
  )
}

/** 假供应商的回答；不是这两种提示词的返回 undefined */
export const historyReply = (input) =>
  input.startsWith(FIND_HEAD) ? findReply(input) : input.startsWith(SORT_HEAD) ? sortReply(input) : undefined
