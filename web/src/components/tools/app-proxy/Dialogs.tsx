import { useState } from 'react'
import { t } from '@shared/i18n'
import type { AppProxyProgram } from '@shared/tools/app-proxy/schema'
import { usersOf } from '@shared/tools/app-proxy/status'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { AddProgram } from './AddProgram'
import type { Ask, Ctx } from './menus'
import { ProgramPicker, type Picked } from './ProgramPicker'
import { SubForm } from './ProxyForms'
import { StaticAdd } from './StaticAdd'
import { pageActions } from './use-app-proxy'
import type { Selected } from './view'

/** 这个页面的所有弹窗。从列表、详情、右键菜单打开的是同一个，关掉后看刚加的那一项 */
export function Dialogs({ x, ask, onClose }: { x: Ctx; ask?: Ask; onClose: () => void }) {
  if (!ask) return null
  const { page, o } = x
  const done = (kind: Selected['kind']) => (id?: string) => {
    onClose()
    if (id) x.go({ kind, id })
  }
  switch (ask.do) {
    case 'program':
      return <AddProgram page={page} o={o} onClose={done('program')} />
    case 'sub':
      return <SubForm page={page} edit={ask.edit} onClose={ask.edit ? onClose : done('proxy')} />
    case 'static':
      return (
        <StaticAdd
          page={page}
          o={o}
          edit={ask.edit}
          forProgram={ask.forProgram}
          // 从程序的线路上点的「加静态 IP」：加完还停在这个程序，看它的线路变了没有
          onClose={ask.edit || ask.forProgram ? onClose : done('proxy')}
        />
      )
    case 'rename':
      return <Rename x={x} of={ask.of} name={ask.name} onClose={onClose} />
    case 'exe':
      return <ChangeExe x={x} program={ask.program} onClose={onClose} />
    case 'remove':
      return ask.of.kind === 'program' ? (
        <RemoveProgram x={x} id={ask.of.id} onClose={onClose} />
      ) : (
        <RemoveProxy x={x} id={ask.of.id} onClose={onClose} />
      )
  }
}

function RemoveProgram({ x, id, onClose }: { x: Ctx; id: string; onClose: () => void }) {
  const a = x.o.config.programs.find((p) => p.id === id)
  if (!a) return null
  return (
    <ConfirmDialog
      open
      title={t('把「{name}」从名单移除？', { name: a.name })}
      description={t('移除后它直接上网，不再走代理，也不再拦它。换名单时名单里别的程序会断一下网，几秒就好。')}
      confirmText={t('移除')}
      onOpenChange={(v) => !v && onClose()}
      onConfirm={async () => {
        await pageActions(x.page).removeProgram(id)
        onClose()
      }}
    />
  )
}

function RemoveProxy({ x, id, onClose }: { x: Ctx; id: string; onClose: () => void }) {
  const p = x.o.config.proxies.find((y) => y.id === id)
  if (!p) return null
  const users = usersOf(x.o.config, id)
  return (
    <ConfirmDialog
      open
      title={t('删掉「{name}」？', { name: p.name })}
      description={
        users.length
          ? t('{list} 走它。删掉后它们不会改成直接上网，会一直断网，直到你给它们换一条线路。', {
              list: users.map((a) => a.name).join('、'),
            })
          : t('现在没有程序走它。地址和密码会一起删掉。')
      }
      onOpenChange={(v) => !v && onClose()}
      onConfirm={async () => {
        await pageActions(x.page).removeProxy(id)
        onClose()
      }}
    />
  )
}

function Rename({ x, of, name, onClose }: { x: Ctx; of: Selected; name: string; onClose: () => void }) {
  const act = pageActions(x.page)
  const [value, setValue] = useState(name)
  const [error, setError] = useState('')
  const busy = x.page.busy.includes('patch')
  const next = value.trim()
  const save = async () => {
    if (!next || busy) return
    if (next === name) return onClose()
    const patch = of.kind === 'program' ? act.patchProgram : act.patchProxy
    if (await patch(of.id, { name: next }, setError)) onClose()
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && !busy && onClose()}
      title={of.kind === 'program' ? t('程序改名') : t('代理改名')}
      size="sm"
      footer={
        <>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            {t('取消')}
          </Button>
          <Button size="sm" variant="primary" disabled={!next || busy} onClick={() => void save()}>
            {t('保存')}
          </Button>
        </>
      }
    >
      <Field label={t('名字')} hint={t('只改这个页面上显示的名字')} error={error}>
        <Input
          autoFocus
          value={value}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setValue(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
          maxLength={of.kind === 'program' ? 80 : 60}
        />
      </Field>
    </Modal>
  )
}

/** 换程序文件：重装到别的位置、当初加错了。名字、线路、开关都留着 */
function ChangeExe({ x, program, onClose }: { x: Ctx; program: AppProxyProgram; onClose: () => void }) {
  const [picked, setPicked] = useState<Picked[]>([])
  const [error, setError] = useState('')
  const busy = x.page.busy.includes('patch')
  const one = picked[0]
  const save = async () => {
    if (!one) return
    if (await pageActions(x.page).patchProgram(program.id, { exe: one.exe }, setError)) onClose()
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && !busy && onClose()}
      title={t('给「{name}」换程序文件', { name: program.name })}
      size="md"
      className="h-[min(720px,calc(100dvh-3.75rem))]"
      footer={
        <>
          <span className="min-w-0 truncate text-footnote text-subtle" title={program.exe}>
            {t('现在是 {file}', { file: program.exe })}
          </span>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            {t('取消')}
          </Button>
          <Button size="sm" variant="primary" disabled={!one || busy} onClick={() => void save()}>
            {t('换上')}
          </Button>
        </>
      }
    >
      {/* 只换一个：再点别的就换成它 */}
      <ProgramPicker
        className="-mt-3 flex-1"
        picked={picked}
        onPick={(list) => {
          setPicked(list.slice(-1))
          setError('')
        }}
        existing={x.o.config.programs}
      />
      {error && <p className="text-footnote text-danger">{error}</p>}
    </Modal>
  )
}
