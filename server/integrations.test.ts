import assert from 'node:assert/strict'
import test from 'node:test'
import { INTEGRATIONS, authState, getIntegration, logoutArgs, type Platform } from '../shared/integrations.ts'

const PLATFORMS: Platform[] = ['win32', 'darwin', 'linux']

/**
 * 所有授权工具共用的结构约束：设置页和接口全靠这些字段，
 * 少一个（例如某个平台没有安装命令）卡片上就会出现空按钮或者跑不了的命令。
 */
test('每个授权工具的定义都完整，三个平台都有安装方式', () => {
  const ids = new Set<string>()
  for (const def of INTEGRATIONS) {
    assert.ok(!ids.has(def.id), `id 重复：${def.id}`)
    ids.add(def.id)
    assert.ok(def.name.trim(), `${def.id} 没有 name`)
    assert.ok(def.command.trim(), `${def.id} 没有 command`)
    assert.ok(def.versionArgs.length, `${def.id} 没有 versionArgs`)
    assert.ok(def.description.trim(), `${def.id} 没有 description`)
    assert.match(def.docsUrl ?? '', /^https:\/\//, `${def.id} 的 docsUrl 不是 https`)
    assert.ok(def.auth.login.length, `${def.id} 没有浏览器授权命令`)
    // 正则写错时运行时只会静默认不到账号/授权码，这里提前编一遍
    for (const key of ['account', 'code', 'ready'] as const) {
      const re = def.auth[key]
      if (re) assert.doesNotThrow(() => new RegExp(re.source, re.flags), `${def.id} 的 ${key} 正则无效`)
    }
    for (const p of PLATFORMS) {
      assert.ok(def.install[p]?.trim(), `${def.id} 在 ${p} 上没有安装命令`)
      if (!def.setup) continue
      const steps = def.setup[p]
      assert.ok(steps?.length, `${def.id} 在 ${p} 上没有一键安装做法`)
      for (const step of steps ?? []) {
        if (step === 'download') assert.ok(def.dataBin, `${def.id} 在 ${p} 上写了 download，但没有 dataBin`)
        else assert.ok(step.length > 0 && step.every((a) => typeof a === 'string' && a), `${def.id} 的安装步骤是空的`)
      }
    }
    for (const env of [def.env, def.quietEnv]) {
      for (const [key, value] of Object.entries(env ?? {})) {
        assert.ok(key, `${def.id} 的环境变量没有名字`)
        assert.equal(typeof value, 'string', `${def.id} 的环境变量 ${key} 不是字符串`)
      }
    }
  }
})

/** vercel@65.2.0 的实际输出：whoami 未登录退出码 1，已登录的 JSON 里带 username */
test('vercel：没登录时是未授权，已登录时能认出账号', () => {
  const def = getIntegration('vercel')
  if (!def) throw new Error('没有 vercel 定义')
  const state = (output: string, code: number) => authState(def, code, output)
  // vercel whoami --format json：未登录（退出码 1）
  assert.deepEqual(state('{\n  "loggedIn": false,\n  "cliVersion": "65.2.0",\n  "linkedProject": null\n}', 1), {
    authed: false,
    account: '',
  })
  // 已登录：源码里 jsonOutput.username 是 Vercel 用户名
  assert.deepEqual(
    state('{\n  "team": null,\n  "plan": "hobby",\n  "username": "demo-user",\n  "email": "demo@example.com"\n}', 0),
    { authed: true, account: 'demo-user' },
  )
  // 退出码 0 但输出里认不出账号时，不编一个账号出来
  assert.deepEqual(state('Logged in as demo (cached)', 0), { authed: true, account: '' })
})

test('vercel：命令、授权方式和环境变量按 CLI 的实际能力配', () => {
  const def = getIntegration('vercel')
  if (!def) throw new Error('没有 vercel 定义')
  assert.equal(def.command, 'vercel')
  assert.deepEqual(def.versionArgs, ['--version'])
  assert.equal(def.docsUrl, 'https://vercel.com/docs/cli')
  assert.deepEqual(def.auth.status, ['whoami', '--format', 'json'])
  assert.deepEqual(def.auth.login, ['login'])
  assert.deepEqual(def.auth.logout, ['logout'])
  // vercel 没有把 token 存进凭据的子命令（--token / VERCEL_TOKEN 只对单次命令生效），
  // 配了 token 面板就会展示一个其实授权不了任何东西的入口
  assert.equal(def.auth.token, undefined)
  assert.equal(def.env?.NO_UPDATE_NOTIFIER, '1')
  assert.equal(def.env?.VERCEL_TELEMETRY_DISABLED, '1')
  // device code flow 打印的授权链接里的 user_code 就是要用户输入的授权码
  const output = '  Visit https://vercel.com/oauth/device?user_code=ABCD-1234\n'
  assert.equal(output.match(def.auth.code!)?.[1], 'ABCD-1234')
})

/** lark-cli v1.0.100（cmd/auth/status.go）：auth status 总是退出 0，看 "identity"；没建应用时报 not configured */
test('飞书：auth status 退出 0 也要 identity 是 user 才算登录，没建应用时先建应用', () => {
  const def = getIntegration('feishu')
  if (!def) throw new Error('没有 feishu 定义')
  const state = (output: string, code: number) => authState(def, code, output)
  const user = `{\n  "appId": "cli_x",\n  "identities": {\n    "bot": { "status": "ready", "available": true },\n    "user": { "status": "ready", "available": true, "userName": "张三" }\n  },\n  "identity": "user"\n}`
  assert.deepEqual(state(user, 0), { authed: true, account: '张三' })
  // 只有机器人身份（应用建好了、用户没登录）：退出码 0 但不算登录
  assert.deepEqual(state(user.replace('"identity": "user"', '"identity": "bot"'), 0), { authed: false, account: '' })
  const notConfigured = 'Error: not configured\nrun `lark-cli config init --new` in the background.'
  assert.deepEqual(state(notConfigured, 1), { authed: false, account: '' })
  assert.match(notConfigured, def.auth.prepare!.when)
  // 应用建好了只是没登录：不再建一次应用
  const botOnly =
    '{ "note": "User identity is not logged in; bot identity is ready. Run `lark-cli auth login` to enable user identity.", "identity": "bot" }'
  assert.doesNotMatch(botOnly, def.auth.prepare!.when)
  assert.deepEqual(def.auth.login, ['auth', 'login', '--recommend'])
  assert.ok(
    def.credentials?.some((c) => c.key === 'userToken' && c.secret),
    '备用 token 要按保密项存',
  )
})

test('阿里云：GetCallerIdentity 认账号，configure 按提示逐个作答（区域没有就填杭州，已有的保留）', async () => {
  const { promptAnswerer } = await import('./exec/prompt-answer.ts')
  const def = getIntegration('aliyun')!
  const ok =
    '{\n\t"AccountId": "1234567890123456",\n\t"Arn": "acs:ram::1234567890123456:user/dev",\n\t"IdentityType": "RAMUser"\n}'
  assert.deepEqual(authState(def, 0, ok), { authed: true, account: '1234567890123456:user/dev' })
  assert.equal(authState(def, 1, "ERROR: region can't be empty").authed, false)

  // AccessKey：两项按顺序答，区域没有时填 cn-hangzhou，语言回车用默认
  const wrote: string[] = []
  const feed = promptAnswerer(def.auth.prompts!, (l) => wrote.push(l), ['LTAIxxxx', 'your-secret'])
  for (const chunk of [
    "Configuring profile 'default' in 'AK' authenticate mode...\nAccess Key Id []: ",
    'Access Key Secret []: ',
    'Default Region Id []: ',
    'Default Output Format [json]: json (Only support json)\nDefault Language [zh|en] en: ',
    'Saving profile[default] ...Done.\n',
  ])
    feed(chunk)
  assert.deepEqual(wrote, ['LTAIxxxx\n', 'your-secret\n', 'cn-hangzhou\n', '\n'])

  // OAuth：站点回车（中国站），已有区域保留
  const oauth: string[] = []
  const f2 = promptAnswerer(def.auth.prompts!, (l) => oauth.push(l))
  for (const chunk of [
    'OAuth Site Type (CN: 0 or INTL: 1, default: CN): \n',
    'OAuth configuration completed. The temporary Access Key Id and Access Key Secret have been set in the profile.\n\nDefault Region Id [cn-shanghai]: ',
    'Default Output Format [json]: json (Only support json)\n',
    'Default Language [zh|en] zh: ',
  ])
    f2(chunk)
  assert.deepEqual(oauth, ['\n', '\n', '\n'])

  // 退出：删掉当前配置（读 ~/.aliyun/config.json 的 current），读不到时用 default
  assert.deepEqual(logoutArgs(def, '1234567890123456:user/dev', { profile: 'work' }), [
    'configure',
    'delete',
    '--profile',
    'work',
  ])
  assert.deepEqual(def.auth.logoutVars?.profile, { file: '.aliyun/config.json', key: 'current', fallback: 'default' })

  // {account} 没有账号时去掉，有就换上
  const gh = getIntegration('github')!
  assert.deepEqual(logoutArgs(gh, ''), ['auth', 'logout', '--hostname', 'github.com', '--user'])
  assert.deepEqual(logoutArgs(gh, 'me').at(-1), 'me')
})
