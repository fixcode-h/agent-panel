import { useRef } from 'react'
import { t } from '@shared/i18n'
import { ScheduleContentRef, workdayTemplate } from '@shared/schedule'
import { Segmented } from '@/components/ui/segmented'
import { Textarea } from '@/components/ui/input'
import { usePluginScheduleContents } from '@/plugins/registry'
import type { ScheduleForm } from './use-schedule-form'

/**
 * 计划「跑什么」里的内容种类（2026-11-30，GameTest 全面审视 M1）：普通对话自己写 prompt，
 * 插件登记的内容（WebPlugin.scheduleContents）画插件的表单，由它写 prompt。
 * 到点执行只看 prompt，所以插件内容的 prompt 也照样显示出来（只读），用户看得到 Agent 会收到什么
 */
export function ScheduleContentPick({
  form,
  setForm,
  event,
}: {
  form: ScheduleForm
  setForm: (patch: Partial<ScheduleForm>) => void
  /** 按事件触发：说法从「到点后」换成「条件成立后」 */
  event: boolean
}) {
  const contents = usePluginScheduleContents()
  const usable = contents.filter((c) => !c.available || c.available(form.projectId))
  const current = contents.find((c) => c.key === form.content.kind)
  // 插件填进来的名称：用户没改过名称时，换选项还能接着替换；改过就不再动。
  // 新建时预填的「今日工作」模板名也算没改过：选了插件内容还叫「今日工作」会误导
  const autoName = useRef<string | undefined>(undefined)

  const pick = (kind: string) => {
    if (kind === form.content.kind) return
    // 换回普通对话：插件写的 prompt 留着当起点，用户接着改
    setForm({ content: kind ? { kind, config: {} } : ScheduleContentRef.parse({}) })
  }

  const promptLabel = event ? t('条件成立后执行的对话内容') : t('到点后执行的对话内容')
  const options = [
    { id: '', label: t('对话') },
    ...usable.map((c) => ({ id: c.key, label: c.label })),
    // 插件关掉了或这个项目用不了：仍列出来，计划照原 prompt 跑
    ...(form.content.kind && !usable.some((c) => c.key === form.content.kind)
      ? [{ id: form.content.kind, label: t('{name}（不可用）', { name: current?.label ?? form.content.kind }) }]
      : []),
  ]

  return (
    <>
      {options.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-body font-medium">{t('内容')}</span>
          <Segmented label={t('内容')} value={form.content.kind} onChange={pick} options={options} />
          {current?.desc && <span className="text-xs text-subtle">{current.desc}</span>}
        </div>
      )}
      {current && usable.includes(current) ? (
        <>
          <current.Form
            key={current.key}
            projectId={form.projectId}
            config={form.content.config}
            onChange={({ config, prompt, name }) => {
              const patch: Partial<ScheduleForm> = { content: { kind: current.key, config }, prompt }
              const untouched =
                !form.name.trim() || form.name === autoName.current || form.name === workdayTemplate(0).name
              if (name && untouched) {
                patch.name = name
                autoName.current = name
              }
              setForm(patch)
            }}
          />
          <details>
            <summary className="cursor-pointer text-xs text-subtle select-none">
              {t('{label}（由上面的选项生成）', { label: promptLabel })}
            </summary>
            <Textarea rows={6} readOnly className="mt-1.5 text-xs" value={form.prompt} aria-label={promptLabel} />
          </details>
        </>
      ) : (
        <label className="flex flex-col gap-1.5">
          <span className="text-body font-medium">{promptLabel}</span>
          <Textarea
            rows={5}
            value={form.prompt}
            placeholder={t('交给 Agent 的一句话目标，例如：总结今天做的工作')}
            onChange={(e) => setForm({ prompt: e.target.value })}
          />
        </label>
      )}
    </>
  )
}
