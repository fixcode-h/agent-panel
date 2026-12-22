import { Copy, Globe, House, MapPin, Plus, RefreshCw, Repeat, SquareTerminal, Waypoints } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppProxyProgram, SubProxy } from '@shared/tools/app-proxy/schema'
import { online } from '@shared/tools/app-proxy/status'
import { useNow } from '@/lib/useNow'
import { IconButton } from '@/components/ui/icon-button'
import { copyText, openMenu, openMenuAt } from '@/components/ui/item-menu'
import { ChainAdd, ChainLink, ChainNode, LinkChain } from '@/components/ui/link-chain'
import type { StatusTone } from '@/components/ui/status-pill'
import { programMenu, proxyMenu, type Ctx } from './menus'
import { pageActions } from './use-app-proxy'
import { ago, fileName, ms, place, programOf, STATE, statusOf } from './view'

/** 程序 → 订阅节点 → 静态 IP → 网站看到的 IP：断在哪一段一眼看到 */
export function ProgramChain({ x, p, conns }: { x: Ctx; p: AppProxyProgram; conns: number }) {
  const { o, go } = x
  const act = pageActions(x.page)
  const now = useNow(true, 30_000)
  const st = programOf(o, p.id)
  const proxy = o.config.proxies.find((x) => x.id === st.proxy)
  const s = statusOf(o, st.proxy)
  const ok = online(st.state)
  const subId = proxy?.kind === 'static' ? proxy.through : st.proxy
  const sub = o.config.proxies.find((x) => x.kind === 'sub' && x.id === subId) as SubProxy | undefined
  // 开关关着、组件没跑这些是「没在用」，不是线路坏了，线路上的端点按灰色画
  const idle = !ok && st.state !== 'down'
  const nodeTone: StatusTone = idle ? 'idle' : s.broken === 'node' ? 'err' : 'ok'
  const lastTone: StatusTone = idle ? 'idle' : st.state === 'down' ? 'err' : 'ok'
  const exitOk = ok && !!s.exit
  const statics = o.config.proxies.filter((x) => x.kind === 'static')
  const own = proxy?.kind === 'static' && s.exit?.ip === proxy.host
  return (
    <LinkChain tight className="shrink-0 border-b px-4 py-4 md:px-5">
      <ChainNode
        onContextMenu={(e) => openMenu(e, programMenu(x, p))}
        icon={SquareTerminal}
        tone={STATE[st.state].tone}
        title={t('程序')}
        main={fileName(p.exe)}
        data-chain-node="program"
      >
        {!ok
          ? st.state === 'bare'
            ? t('没接管，它在直接上网')
            : t('新的连接都被拦下')
          : p.children
            ? t('{n} 条连接，带上它启动的程序', { n: conns })
            : t('{n} 条连接', { n: conns })}
      </ChainNode>
      <ChainLink tone={idle ? 'err' : 'ok'} title={idle ? t('出不去') : t('已接管')} />
      {(sub || !proxy) && (
        <ChainNode
          onContextMenu={sub && ((e) => openMenu(e, proxyMenu(x, sub)))}
          icon={Waypoints}
          tone={proxy ? nodeTone : 'idle'}
          title={t('订阅节点')}
          main={s.node || '—'}
          data-chain-node="node"
          tools={
            sub && (
              <IconButton
                icon={Repeat}
                size="sm"
                label={t('换节点')}
                onClick={() => go({ kind: 'proxy', id: sub.id })}
              />
            )
          }
        >
          {!proxy ? (
            t('还没有代理')
          ) : !sub?.enabled ? (
            t('订阅关着')
          ) : idle ? (
            t('没在用')
          ) : s.broken === 'node' ? (
            <span className="text-danger">{s.why}</span>
          ) : (
            [sub.mode === 'pick' ? t('固定一个') : t('自动挑最快'), s.nodeMs ? ms(s.nodeMs) : '']
              .filter(Boolean)
              .join(' · ')
          )}
        </ChainNode>
      )}
      {proxy?.kind === 'static' && (
        <>
          {sub && <ChainLink tone={lastTone} title={st.state === 'down' ? t('到静态 IP 断了') : t('到静态 IP')} />}
          <ChainNode
            onContextMenu={(e) => openMenu(e, proxyMenu(x, proxy))}
            icon={House}
            tone={lastTone}
            title={t('静态 IP')}
            main={proxy.host}
            data-chain-node="static"
            tools={
              <IconButton
                icon={RefreshCw}
                size="sm"
                label={t('重新检测')}
                disabled={o.busy.includes(proxy.id)}
                onClick={() => void act.check(proxy.id)}
              />
            }
          >
            {idle ? (
              t('没在用')
            ) : s.broken === 'static' ? (
              <span className="text-danger">{s.why}</span>
            ) : st.state === 'down' ? (
              t('前面的节点断了，到不了这里')
            ) : (
              [place(s.exit), s.ms ? ms(s.ms) : ''].filter(Boolean).join(' · ') || t('正在检测')
            )}
          </ChainNode>
        </>
      )}
      {proxy?.kind !== 'static' && (
        <>
          <ChainLink tone="idle" title={t('这里可以再加一个静态 IP')} />
          <ChainAdd
            title={t('加静态 IP')}
            data-chain-node="add-static"
            onClick={(e) => {
              if (!statics.length) return x.ask({ do: 'static', forProgram: p })
              openMenuAt(e.currentTarget, [
                { title: t('改走哪个静态 IP') },
                ...statics.map((s) => ({
                  label: s.name,
                  icon: House,
                  hint: s.host,
                  onClick: () => void act.patchProgram(p.id, { via: s.id }),
                })),
                'sep',
                { label: t('添加静态 IP…'), icon: Plus, onClick: () => x.ask({ do: 'static', forProgram: p }) },
              ])
            }}
          >
            {t('网站看到的就固定是它，换节点也不变')}
          </ChainAdd>
        </>
      )}
      <ChainLink tone={ok ? 'ok' : 'idle'} title={t('到网站')} />
      <ChainNode
        onContextMenu={(e) =>
          openMenu(e, [
            exitOk && { label: t('复制 IP'), icon: Copy, hint: s.exit!.ip, onClick: () => copyText(s.exit!.ip) },
            {
              label: t('重新核对'),
              icon: RefreshCw,
              disabled: !st.proxy || o.busy.includes(st.proxy),
              onClick: () => void act.check(st.proxy),
            },
          ])
        }
        icon={exitOk ? MapPin : Globe}
        tone={exitOk ? 'ok' : 'idle'}
        title={t('网站看到的 IP')}
        main={exitOk ? s.exit!.ip : '—'}
        data-chain-node="exit"
      >
        {!ok
          ? st.state === 'bare'
            ? t('你自己的 IP')
            : t('没有流量出去')
          : !s.exit
            ? t('正在核对')
            : own
              ? t('和静态 IP 一致 · {time}核对', { time: ago(s.exit.at, now) })
              : [place(s.exit), t('{time}核对', { time: ago(s.exit.at, now) })].filter(Boolean).join(' · ')}
      </ChainNode>
    </LinkChain>
  )
}
