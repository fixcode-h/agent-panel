import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpConfig, FrpOverview } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { onIntegrationsChanged } from '@/lib/integrations/changed'
import { openPageStream } from '@/lib/live/page-stream'
import { toast } from '@/lib/toast'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 小工具「远程桌面（frp）」页面的状态：服务端整份状态 + 本页改着还没存的配置草稿。
 * 服务端推的新状态在没改动时直接替换草稿；改着的时候只换服务端那份，草稿不被冲掉。
 * 密码、阿里云 Secret 只在这里过一下：保存或登录时交给服务端，不回到网页。
 */
export function useFrp() {
  const [data, setData] = useState<FrpOverview | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<FrpConfig | null>(null)
  /** 这次输入的 SSH 密码：记住密码方式下保存时存进加密区，其他方式只随这次登录发 */
  const [password, setPassword] = useState('')
  const [aliyunSecret, setAliyunSecret] = useState('')
  const [busy, setBusy] = useState('')

  const take = (o: FrpOverview) => {
    setData((prev) => {
      setDraft((d) => (!d || !prev || same(d, prev.config) ? o.config : d))
      return o
    })
  }

  // 在「账号授权」里登录或退出阿里云后重新取一次：阿里云下拉和安全组卡片跟着变
  useEffect(
    () =>
      onIntegrationsChanged((ids) => {
        if (ids.includes('aliyun'))
          call(C.frp)
            .then(take)
            .catch(() => {})
      }),
    [],
  )

  useEffect(() => {
    const load = () =>
      call(C.frp)
        .then(take)
        .catch((e) => setError((e as Error).message))
    void load()
    // 部署进度、frpc 状态由服务端推（server/tools/frp/state.ts），不轮询
    const stream = openPageStream()
    stream.on('frp', (e) => {
      try {
        take((JSON.parse(e.data) as { overview: FrpOverview }).overview)
      } catch {
        // 坏的一条推送不影响下一条
      }
    })
    // 断开期间的状态没推到（断线、标签页在后台让出连接），连回来补取
    stream.onReconnect(load)
    return () => stream.close()
  }, [])

  const savedPw = draft?.auth === 'savedPassword' && !!password
  const dirty = !!draft && !!data && (!same(draft, data.config) || savedPw || !!aliyunSecret.trim())

  const save = async (extra: { clearPassword?: boolean; clearAliyunSecret?: boolean } = {}) => {
    if (!draft) return
    const o = await call(C.frpSave, {
      body: {
        config: draft,
        password: draft.auth === 'savedPassword' ? password || undefined : undefined,
        aliyunSecret: aliyunSecret.trim() || undefined,
        ...extra,
      },
    })
    setData(o)
    setDraft(o.config)
    if (draft.auth === 'savedPassword') setPassword('')
    setAliyunSecret('')
    return o
  }

  /** 跑一个动作：有没存的改动先存（服务端按存下的配置做事），出错弹提示 */
  const run = async <T>(name: string, fn: (pw: { password?: string }) => Promise<T>, saveFirst = true) => {
    setBusy(name)
    try {
      if (saveFirst && dirty) await save()
      const r = await fn({ password: password || undefined })
      return r
    } catch (e) {
      toast.error((e as Error).message)
      return undefined
    } finally {
      setBusy('')
    }
  }

  const reset = () => {
    if (data) setDraft(data.config)
    setPassword('')
    setAliyunSecret('')
  }

  const patch = (fn: (c: FrpConfig) => FrpConfig) => setDraft((d) => (d ? fn(d) : d))

  const saveNow = () =>
    run('save', () => save(), false).then((o) => {
      if (o) toast.success(t('已保存'))
    })

  // 要登录服务器的动作（测试登录、部署、查 frps）能不能点：服务器卡片和 frps 卡片共用一份判断
  const needPw =
    !!draft &&
    !!data &&
    (draft.auth === 'askEveryTime' ||
      (draft.auth === 'savedPassword' && !data.secrets.password) ||
      (draft.auth === 'panelKey' && !data.secrets.panelKey))
  const pwReady = !needPw || !!password
  const canSsh = !!draft?.host && pwReady && !data?.job?.running && !busy

  return {
    data,
    setData,
    needPw,
    pwReady,
    canSsh,
    error,
    draft,
    patch,
    dirty,
    password,
    setPassword,
    aliyunSecret,
    setAliyunSecret,
    busy,
    run,
    reset,
    save,
    saveNow,
  }
}

export type FrpPage = ReturnType<typeof useFrp>
