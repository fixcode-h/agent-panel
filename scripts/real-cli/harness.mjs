/**
 * 真实 CLI + 本地假接口（echo-model.mjs，不花钱、不登录）的核对脚本共用的部分：
 * 找程序、给每个 CLI 用干净的环境单独起一个进程、起真的面板服务并把它指到假接口、一句句发消息看请求。
 *
 * 二进制用 CLAUDE_BIN / CODEX_BIN / PI_BIN 指定，不写就用 PATH 里的。没装时让 check.mjs 装到临时目录：
 *   npm run test:real-cli -- --install pinned
 *
 * 干净的环境：只留 PATH 和上面三个变量，用户目录是临时的，key 是假的——不会用到这台机器上的登录、key、设置和真实接口
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startEchoModel } from './echo-model.mjs'

export const BIN_ENV = { claude: 'CLAUDE_BIN', codex: 'CODEX_BIN', pi: 'PI_BIN' }
export const binOf = (kind) => process.env[BIN_ENV[kind]] || kind

export const versionOf = (kind) => {
  try {
    return execFileSync(binOf(kind), ['--version'], { stdio: 'pipe' }).toString().trim()
  } catch {
    return ''
  }
}

/** 里层：这个进程要核对的 CLI；外层（用户敲的那次）为空 */
export const innerKind = process.env.REAL_CLI_KIND

/**
 * 外层：每个 CLI 用干净的环境单独起一个 file（runShard 一个进程只跑一次）。
 * kinds 是这个脚本支持的；asked 是命令行点名的，不写就跑找得到的。env 是要多带进去的变量。返回失败了几个
 */
export function runClean(file, kinds, asked, env = {}) {
  const wanted = asked.length ? asked.filter((k) => kinds.includes(k)) : kinds.filter(versionOf)
  const bad = asked.filter((k) => !BIN_ENV[k] || !versionOf(k))
  if (bad.length || (!wanted.length && !asked.length)) {
    console.error(
      `跑不了 ${bad.join('、') || '（一个 CLI 都没找到）'}：用 CLAUDE_BIN / CODEX_BIN / PI_BIN 指定程序，写法见 scripts/real-cli/harness.mjs 开头`,
    )
    return 1
  }
  let failed = 0
  for (const kind of wanted) {
    const home = mkdtempSync(path.join(tmpdir(), 'real-cli-home-'))
    const keep = ['PATH', ...Object.values(BIN_ENV)].filter((k) => process.env[k])
    const r = spawnSync(process.execPath, [file], {
      env: {
        ...Object.fromEntries(keep.map((k) => [k, process.env[k]])),
        HOME: home,
        USERPROFILE: home,
        REAL_CLI_KIND: kind,
        ...env,
      },
      stdio: 'inherit',
    })
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    if (r.status) failed++
  }
  return failed
}

export const count = (s, x) => s.split(x).length - 1

/**
 * 请求里交给模型的工具，摊平成 { name, … }，带命名空间的写成「空间/名字」。Codex 的 gpt-5.6 以后走「代码模式」：
 * 工具不在 tools 里，在 input 的 additional_tools 那一条，外面套一层名叫 functions 的空间
 */
export const toolsOf = (body) =>
  (body.tools?.length ? body.tools : (body.input ?? []).flatMap((m) => (m.type === 'additional_tools' ? m.tools : [])))
    .flatMap((t) =>
      t.type !== 'namespace'
        ? [t]
        : t.tools.map((x) => (t.name === 'functions' ? x : { ...x, name: `${t.name}/${x.name}` })),
    )
    .map((t) => ({ ...t, name: t.name ?? t.type }))

/**
 * 里层：把面板指到假接口。cli 是这个 CLI 的 { protocol, model, models, settings }：
 * model 是默认模型，models 是接口报的模型，settings 是要多写的 CLI 设置。
 * reply(body) 决定假接口怎么回（见 echo-model.mjs），不给就一直回「ok」
 */
export async function realPanel(api, cli, { reply } = {}) {
  const { call, waitFor, onExit, projectDir, dataDir, tmp } = api
  const log = path.join(tmp, 'model.jsonl')
  const mock = await startEchoModel({ log, reply })
  onExit(mock.close)
  const requests = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l).body)
      : []

  const setCli = (settings = {}) =>
    call('PUT', '/settings', {
      stepTimeoutMinutes: 5,
      defaultCli: innerKind,
      apis: [
        {
          id: 'mock',
          name: 'Mock',
          provider: 'mock',
          protocol: cli.protocol,
          baseUrl: `http://127.0.0.1:${mock.port}`,
          apiKey: 'sk-mock',
          models: cli.models ?? [cli.model],
        },
      ],
      clis: {
        [innerKind]: {
          enabled: true,
          command: binOf(innerKind),
          defaultModel: cli.model,
          authMode: 'api',
          apiId: 'mock',
          ...cli.settings,
          ...settings,
        },
      },
    })
  await setCli()
  // 服务启动后还在后台装自带角色，它们的名单写在 spawn_agents 的说明里：等名单不再变，免得第二轮的工具定义真的变了
  let roles = -1
  await waitFor(
    async () => {
      const was = roles
      roles = (await call('GET', '/agents')).length
      if (was === roles && roles > 0) return true
      await new Promise((r) => setTimeout(r, 500))
      return false
    },
    { timeout: 30000, label: '自带角色装好' },
  )
  const role = (instructions) => ({
    name: '核对',
    cli: innerKind,
    description: '',
    model: '',
    icon: 'bot',
    categoryId: '',
    instructions,
    extraArgs: [],
    enabled: true,
  })
  const agent = await call('POST', '/agents', role('ROLE_V1 按甲做法做事。'))
  const setRole = (text) => call('PUT', `/agents/${agent.id}`, { ...agent, ...role(text) })
  const wf = await call('POST', '/workflows', {
    name: '单步',
    description: '',
    mainAgentId: agent.id,
    members: [],
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [{ id: 'n1', title: '做', agentId: '', instructions: '做。', x: 0, y: 0 }],
        edges: [
          { id: 'e1', from: 'start', to: 'n1' },
          { id: 'e2', from: 'n1', to: 'end' },
        ],
      },
    ],
    entryFlowId: 'main',
    document: '',
  })
  const project = await call('POST', '/projects', {
    name: '示例',
    description: '',
    path: projectDir,
    categoryId: '',
    workflowId: wf.id,
  })

  // 几个对话共用一个序号：按「第几句」在请求里认是哪一轮，不能重
  let n = 0
  /** 一个对话：say 发一句话，等这一轮跑完，返回这一轮的请求；extra 是新建对话时多带的（例如 model） */
  function talk(extra = {}) {
    let id = ''
    // 页面开着时进程不退出，停在等下一句上才算回复完；没开时等进程结束
    let kept = false
    const task = () => call('GET', `/tasks/${id}`)
    const settled = () =>
      waitFor(
        async () => {
          const t = await task()
          return kept ? t.awaitingUser : t.status !== 'running'
        },
        { timeout: 60000, label: kept ? '停在等下一句' : '这一轮结束' },
      )
    const watch = (active) => {
      kept = active
      return call('POST', `/tasks/${id}/presence`, { viewerId: 'real', active })
    }
    // 起过几次 CLI 进程：看得出保活的进程是接着用还是重开了
    const starts = () =>
      count(readFileSync(path.join(dataDir, 'tasks/projects', project.id, `${id}.log`), 'utf8'), '对话的 CLI 进程启动')
    /** more 是跟着这一句一起换的（例如 model） */
    const say = async (text, more = {}) => {
      const mark = `第${++n}句`
      const prompt = `${mark}：${text}`
      const from = requests().length
      if (id) await call('POST', `/tasks/${id}/messages`, { text: prompt, ...more })
      else
        id = (
          await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: agent.id, ...extra, prompt })
        ).id
      // 这一轮对话自己的那次请求：带着角色设定的（起标题这类辅助请求没有）
      const body = await waitFor(
        () => requests().find((b) => [mark, 'ROLE_V'].every((x) => JSON.stringify(b).includes(x))),
        { timeout: 60000, label: `「${mark}」那一轮的请求` },
      ).catch(async (e) => {
        const x = await task()
        console.error(JSON.stringify(x.messages.map((m) => [m.role, m.text?.slice(0, 300), m.alert?.detail])))
        throw e
      })
      await settled()
      const history = body.messages ?? body.input
      return {
        body,
        history,
        tools: JSON.stringify(toolsOf(body)),
        // 这一轮交给模型的用户消息（最后一条）
        last: JSON.stringify(history.filter((m) => m.role === 'user').slice(-1)),
        all: JSON.stringify(history),
        // 这一句发出之后假接口收到的全部请求，含压缩、接着调工具的那几次
        sent: requests().slice(from),
      }
    }
    return { say, settled, watch, starts, task }
  }
  return { port: mock.port, requests, setCli, agent, setRole, project, talk }
}
