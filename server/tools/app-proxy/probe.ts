/**
 * 用一个临时的内核试一试：读订阅里有哪些节点、静态 IP 通不通是什么协议。
 * 不在正式内核里试：试错了会影响正在走代理的程序。
 */
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { areaOf } from '../../../shared/tools/app-proxy/areas.ts'
import { buildKernelConfig, kernelBase, realProxy, subProvider } from '../../../shared/tools/app-proxy/kernel-config.ts'
import { dialErrorText, parseKernelLine } from '../../../shared/tools/app-proxy/kernel-log.ts'
import {
  StaticProxy,
  type AppProxyConfig,
  type ExitInfo,
  type ProbeResult,
  type StaticDraft,
  type StaticProtocol,
} from '../../../shared/tools/app-proxy/schema.ts'
import { exitInfo } from './exit-ip.ts'
import { freePort, kernelCall, newController, spawnKernel } from './kernel-process.ts'
import { ensureKernel } from './packages.ts'
import { KERNEL_DIR, readNodes, subFile, writeSubFile, type StoredNode } from './store.ts'
import { TEST_URL } from './test-urls.ts'

const bin = () => ensureKernel({ onPercent: () => {}, onSource: () => {} })

/** 读订阅内容里的节点；内核读不出来时抛出原因 */
export async function readSubNodes(body: string): Promise<StoredNode[]> {
  const tmp = `probe-${randomBytes(4).toString('hex')}`
  await writeSubFile(tmp, body)
  let error = ''
  const controller = await newController()
  try {
    const k = await spawnKernel({
      bin: await bin(),
      controller,
      config: { ...kernelBase(controller), 'proxy-providers': { probe: subProvider(subFile(tmp)) } },
      onLog: (level, msg) => {
        if (level === 'error' && msg.includes('provider probe')) error = msg
      },
    })
    try {
      // 控制接口先起来，节点文件随后才读完
      for (let i = 0; i < 50; i++) {
        const p = await kernelCall<{ proxies: { name: string; type: string }[] }>(
          controller,
          'GET',
          '/providers/proxies/probe',
        ).catch(() => null)
        if (p?.proxies.length) return p.proxies.map((n) => ({ name: n.name, type: n.type, area: areaOf(n.name) }))
        if (error) break
        await new Promise((r) => setTimeout(r, 100))
      }
    } finally {
      k.stop()
      await k.exited
    }
  } finally {
    await rm(path.join(KERNEL_DIR, 'subs', `${tmp}.yaml`), { force: true })
  }
  throw new Error(t('这个地址返回的内容里没有节点，确认一下是不是 Clash 或 v2ray 的订阅地址'))
}

const CANDIDATES: { id: string; protocol: StaticProtocol }[] = [
  { id: 's', protocol: 'socks5' },
  { id: 'h', protocol: 'http' },
  { id: 't', protocol: 'https' },
]

type Candidate = (typeof CANDIDATES)[number]

/**
 * 几种协议一起试，有一个通了马上返回。协议不对的那几个常常没有回应、要等到超时，
 * 所以有一个已经明确说「账号不对」时，再等一会儿没有别的通就算完
 */
function firstHit(list: Candidate[], portOf: (c: Candidate) => number, errors: () => string[]) {
  return new Promise<{ c: Candidate; exit: ExitInfo & { ms: number } } | null>((resolve) => {
    let left = list.length
    const end = (v: Parameters<typeof resolve>[0]) => {
      clearTimeout(poll)
      resolve(v)
    }
    const until = Date.now() + 15_000
    const look = () => {
      const refused = errors().some((e) => dialErrorText(e) === t('账号或密码不对'))
      if (Date.now() > until || refused) return end(null)
      poll = setTimeout(look, 500)
    }
    let poll = setTimeout(look, 2000)
    for (const c of list)
      exitInfo(portOf(c), 12_000).then(
        (exit) => end({ c, exit }),
        () => {
          if (!--left) end(null)
        },
      )
  })
}

/** 试一个静态 IP：先看节点通不通，再按 SOCKS5、HTTP、HTTPS 同时登录，哪个通用哪个 */
export async function probeStatic(draft: StaticDraft, password: string, config: AppProxyConfig): Promise<ProbeResult> {
  const sub = config.proxies.find((p) => p.kind === 'sub' && p.id === draft.through)
  const list = CANDIDATES.filter((c) => !draft.protocol || c.protocol === draft.protocol)
  const ports: Record<string, number> = {}
  for (const c of list) ports[c.id] = await freePort()
  const proxies = list.map((c) =>
    StaticProxy.parse({ ...draft, kind: 'static', id: c.id, name: c.id, protocol: c.protocol, through: sub?.id ?? '' }),
  )
  const controller = await newController()
  const errors = new Map<string, string>()
  const k = await spawnKernel({
    bin: await bin(),
    controller,
    config: buildKernelConfig({
      config: {
        on: true,
        exit: '',
        blockOthers: false,
        ignored: [],
        programs: [],
        proxies: [...(sub ? [{ ...sub, enabled: true }] : []), ...proxies],
      },
      passwords: Object.fromEntries(list.map((c) => [c.id, password])),
      nodes: sub ? { [sub.id]: await readNodes(sub.id) } : {},
      controller,
      checkPorts: ports,
      subFile,
      testUrl: TEST_URL,
    }),
    onLog: (_level, msg) => {
      const l = parseKernelLine(msg)
      if (l?.kind === 'fail') errors.set(l.group, l.error)
    },
  })
  const steps: ProbeResult['steps'] = []
  try {
    if (sub) {
      const group = encodeURIComponent(realProxy(sub.id))
      // 先把节点都测一遍，临时内核里还没有哪个快的记录
      await kernelCall(
        controller,
        'GET',
        `/group/${group}/delay?url=${encodeURIComponent(TEST_URL)}&timeout=5000`,
      ).catch(() => {})
      const now = await kernelCall<{ now: string }>(controller, 'GET', `/proxies/${group}`)
      const d = await kernelCall<{ delay: number }>(
        controller,
        'GET',
        `/proxies/${group}/delay?url=${encodeURIComponent(TEST_URL)}&timeout=6000`,
      ).catch(() => null)
      steps.push(
        d
          ? { id: 'node', state: 'ok', note: `${now.now} · ${d.delay} ms` }
          : { id: 'node', state: 'err', note: t('订阅里的节点都连不上') },
      )
      if (!d) return { ok: false, protocol: '', exit: null, ms: null, steps }
    }
    const hit = await firstHit(
      list,
      (c) => ports[c.id]!,
      () => [...errors.values()],
    )
    if (hit?.exit) {
      const { ms, ...exit } = hit.exit
      steps.push({ id: 'login', state: 'ok', note: hit.c.protocol.toUpperCase() })
      steps.push({ id: 'exit', state: 'ok', note: exit.ip })
      return { ok: true, protocol: hit.c.protocol, exit, ms, steps }
    }
    // 协议没对上时报的是「连上后被断开」，账号不对、超时才说明问题：先挑有用的
    const texts = list.map((c) => dialErrorText(errors.get(realProxy(c.id)) ?? '')).filter(Boolean)
    const why =
      texts.find((x) => x === t('账号或密码不对')) ??
      texts.find((x) => x === t('连接超时，没有回应')) ??
      texts[0] ??
      t('登录上了，但打不开任何网站')
    steps.push({ id: 'login', state: 'err', note: why })
    return { ok: false, protocol: '', exit: null, ms: null, steps }
  } finally {
    k.stop()
    await k.exited
  }
}
