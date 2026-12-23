// 用户点「审查改动」（shared/review/ask.ts）：假 CLI 照要求派一次评审，评审交两条带编号的意见，
// 结论推回来后逐条列给用户，能提问就弹出来请用户定。端到端测试和界面检查用，和 SUBMIT_MERGE 那套收尾流程分开。

/** 面板交给对话的要求里的标题 */
const ASKED = '## 用户要审查改动'
/** 写在交给评审的指令里：评审据此给下面两条意见 */
const LETTER = 'USER_REVIEW'
/** 评审回复的结尾：派它的那一轮靠它认出「结论回来了」 */
const DONE = '[fake-ask-review]'

const FINDINGS = [
  { id: 'R1', level: 'P1', must: true, text: 'app.txt 第 1 行：空名字没拦，保存后列表里会多一行空白' },
  { id: 'R2', level: 'P2', must: false, text: 'app.txt 第 2 行：提示语写死了中文，切到英文界面还是中文' },
]

/** 用户点了「审查改动」的那一轮，或者结论推回来的那一轮 */
export const isAskReview = (input) => input.includes(ASKED) || input.includes(DONE)

/** 这一轮是用户点了「审查改动」：照要求派评审 */
export async function askReview(input, panelCall) {
  if (!input.includes(ASKED)) return
  const agent = /agent 写「([^」]+)」/.exec(input)?.[1]
  const base = /base 写 "([^"]+)"/.exec(input)?.[1]
  const files = /files 写 (\[.*?\])/.exec(input)?.[1]
  await panelCall('spawn_agents', {
    tasks: [
      {
        agent,
        title: '评审改动',
        instructions: `${LETTER} 独立评审下面的改动。`,
        review: {
          goal: '保存名字：空名字要拦住，提示语跟着界面语言走',
          changes: '- app.txt：加了保存名字',
          checks: '没跑',
          ...(base ? { base } : {}),
          ...(files ? { files: JSON.parse(files) } : {}),
        },
      },
    ],
  })
}

/** 评审子任务拿到的是上面那份指令时，交什么结论；不是就返回 undefined */
export const askVerdict = (all) =>
  all.includes(LETTER)
    ? { verdict: 'fail', blockers: FINDINGS.map(({ level, ...f }) => ({ ...f, text: `[${level}] ${f.text}` })) }
    : undefined

/** 评审子任务的回复 */
export const askReport = (all) =>
  all.includes(LETTER)
    ? `验收结论：不通过\n${FINDINGS.map((f) => `- ${f.id}（${f.level}）${f.text}`).join('\n')}\n${DONE}`
    : undefined

/** 结论推回来的那一轮：列给用户的话 */
export const askSummary = (input) =>
  input.includes(DONE)
    ? `评审完了，两条意见我都核实过：\n\n${FINDINGS.map((f) => `- **${f.id}（${f.level}）** ${f.text}。${f.must ? '核实：成立，建议采纳。' : '核实：成立，但这次没做英文，建议先记下。'}`).join('\n')}`
    : null

/** 同一轮里请用户逐条定（AskUserQuestion 的参数）；提问关着（要求里没让提问）时不问 */
export const askQuestions = (input) =>
  input.includes(DONE)
    ? {
        questions: FINDINGS.map((f) => ({
          question: `${f.id}：${f.text}`,
          header: f.id,
          options: [
            { label: '采纳', description: f.must ? '推荐：确实会出错' : '现在就改' },
            { label: '驳回', description: '不改' },
            { label: '先记下，这次不改', description: f.must ? '留到下次' : '推荐：等做英文时一起改' },
          ],
        })),
      }
    : undefined
