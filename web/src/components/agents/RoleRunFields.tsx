/**
 * 角色页「运行」里的那一组：用哪个模型、思考强度、权限，不常改的收进「高级」（固定用某个 Agent、额外参数、插件）。
 * 主要选模型：选档位跟着「模型」页的三档走，选具体模型就固定用那家；由哪个 Agent 跑按模型自动定（shared/providers/route.ts）
 */
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AgentInput } from '@shared/schema'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { tiersOn } from '@shared/providers/tiers'
import { parseModelRef } from '@shared/providers/ref'
import {
  agentCli,
  agentPermission,
  agentRun,
  cliSettings,
  defaultSettings,
  runModelName,
  supportsEffort,
  tierOf,
} from '@shared/settings'
import { runMode, useCliDef } from '@/lib/cli-models'
import { cliDefaultModel, defaultEffortOptions, effortValue, modelEfforts } from '@/lib/cli-style'
import { useData } from '@/lib/data'
import { useRunLabel } from '@/lib/model-name'
import { cn } from '@/lib/utils'
import { Field, FormSection, Input, Select } from '@/components/ui/input'
import { ModelPicker, RunNote } from '@/components/ui/model-picker'
import { Segmented } from '@/components/ui/segmented'
import { RolePlugins } from './RolePlugins'

// 会改文件、执行任意命令、不用沙箱的权限，界面上标成警告色
const DANGER_PERMS = ['bypassPermissions', 'danger-full-access', 'yolo']

type RunDraft = Pick<AgentInput, 'cli' | 'model' | 'effort' | 'permission' | 'plugins'>

export function RoleRunFields({
  draft,
  onChange,
  args,
  onArgs,
}: {
  draft: RunDraft
  onChange: (p: Partial<RunDraft>) => void
  /** 额外参数的原文：边输入边拆会吃掉空格，由页面存着 */
  args: string
  onArgs: (v: string) => void
}) {
  const { clis, settings } = useData()
  const s = settings ?? defaultSettings()
  const runLabel = useRunLabel()
  // 不看角色自己的思考强度，得到「跟随设置」时的值
  const run = agentRun({ ...draft, effort: '' }, s)
  // 模型和思考强度用这一轮实际走的那家支持的（读不到时是内置建议）
  const def = useCliDef(run.cli, runMode(run))
  const model = run.model || (def && cliDefaultModel(def)?.id) || ''
  const defEffort = run.effort || def?.models.find((m) => m.id === model)?.defaultEffort || ''
  const permDefault = cliSettings(s, run.cli).permission
  const permId = agentPermission(draft, s, run.cli)
  const perm = (def ?? getCli(run.cli))?.permissions.find((p) => p.id === permId) ?? { id: permId, hint: '' }

  // 换模型、换 Agent 都可能换掉实际用谁跑：思考强度新的还认就保留；权限各 Agent 不通用，换了就回到跟随设置
  const pick = (next: Pick<RunDraft, 'cli' | 'model'>) => {
    const cli = agentCli(next, s)
    onChange({
      ...next,
      effort: draft.effort && supportsEffort(cli, draft.effort) ? draft.effort : '',
      ...(cli === run.cli ? {} : { permission: '' }),
    })
  }
  const pickCli = (cli: string) =>
    // 换 Agent 保留档位；具体模型是跟着原来那家选的，新 Agent 不一定跑得了
    cli !== draft.cli && pick({ cli, model: tierOf(draft.model) ? draft.model : '@medium' })

  const cliName = (id: string) => clis.find((c) => c.id === id)?.name ?? getCli(id)?.name ?? id
  const auto = agentCli({ cli: '', model: draft.model }, s)
  const byModel = tiersOn(s.tiers) || parseModelRef(draft.model).kind === 'provider'
  return (
    <FormSection title={t('运行环境')}>
      <div className="flex flex-wrap gap-4">
        <Field
          label={t('模型')}
          className="flex-[3_1_280px]"
          hint={
            run.problem
              ? undefined
              : // 按钮上已经写了是哪家的哪个模型，只补一句谁跑；固定了 Agent、没选模型的按钮上看不出来，写全
                !draft.cli && parseModelRef(draft.model).kind !== 'default'
                ? t('由 {cli} 跑', { cli: cliName(run.cli) })
                : t('现在是 {label}，由 {cli} 跑', {
                    label: runLabel({ cli: run.cli, api: run.api, model: runModelName({ ...run, model }, s) }),
                    cli: cliName(run.cli),
                  })
          }
        >
          <ModelPicker
            tiers
            cli={draft.cli}
            value={draft.model}
            onChange={(ref) => pick({ cli: draft.cli, model: ref })}
            placeholder={t('默认模型')}
          />
          <RunNote cli={draft.cli} model={draft.model} permission={draft.permission} className="mt-1.5" />
        </Field>
        {def && (
          <Field
            label={t('思考强度')}
            hint={t('越高想得越久、越慢。选档位时默认用档位的思考强度。')}
            className="flex-[2_1_180px]"
          >
            <Select
              aria-label={t('思考强度')}
              value={effortValue(def, defEffort, modelEfforts(def, model), draft.effort)}
              onChange={(e) => onChange({ effort: e.target.value })}
              // 只列这个模型支持的强度：模型不认的强度 CLI 会启动即报错退出
              options={defaultEffortOptions(def, defEffort, modelEfforts(def, model))}
            />
          </Field>
        )}
      </div>
      {def && (
        <Field
          label={t('权限')}
          hint={
            <span
              className={cn(
                // 按权限 id 判断，提示文字翻译成英文后正则就匹配不上了
                (DANGER_PERMS.includes(perm.id) || /任意命令|不使用沙箱/.test(perm.hint)) && 'text-warning',
              )}
            >
              {perm.hint}
            </span>
          }
        >
          <div>
            <Segmented
              label={t('权限')}
              // CLI 设置里的权限标（默认），选它就是跟随设置
              value={perm.id === permDefault ? '' : perm.id}
              onChange={(v) => onChange({ permission: v })}
              options={def.permissions.map((p) => ({
                id: p.id === permDefault ? '' : p.id,
                label: p.id === permDefault ? t('{name}（默认）', { name: p.label }) : p.label,
              }))}
            />
          </div>
        </Field>
      )}
      <Advanced open={!!draft.cli || !!args.trim() || !!draft.plugins?.length}>
        <Field
          label="Agent"
          className="max-w-[320px]"
          hint={t('一般不用选：选了模型就知道由谁跑。固定以后三档用这个 Agent 自己的设置，不看「模型」页。')}
        >
          <Select
            aria-label="Agent"
            value={draft.cli}
            onChange={(e) => pickCli(e.target.value)}
            // 停用或没安装的 CLI 不给选；当前选着的照常显示，并标出原因
            options={[
              {
                value: '',
                label: byModel
                  ? t('按模型自动选（现在是 {cli}）', { cli: cliName(auto) })
                  : t('跟随默认 Agent（现在是 {cli}）', { cli: cliName(auto) }),
              },
              ...clis
                .filter((c) => (c.installed && c.enabled) || c.id === draft.cli)
                .map((c) => ({
                  value: c.id,
                  label: c.name + (!c.installed ? ` · ${t('未安装')}` : c.enabled ? '' : ` · ${t('已停用')}`),
                })),
            ]}
          />
        </Field>
        <Field
          label={t('额外参数')}
          hint={t('追加给 {cli} 的参数，用空格分隔，含空格的值用引号包住。对话里换成别的 Agent 跑时不带。', {
            cli: cliName(run.cli),
          })}
        >
          <Input
            value={args}
            onChange={(e) => onArgs(e.target.value)}
            placeholder={t('例如：--add-dir ../shared')}
            className="font-mono text-body"
          />
        </Field>
        <RolePlugins
          cli={draft.cli}
          model={draft.model}
          value={draft.plugins}
          onChange={(plugins) => onChange({ plugins })}
        />
      </Advanced>
    </FormSection>
  )
}

/** 不常改的收起来；open 是一打开时的样子：里面改过东西就展开，不然看不出它为什么和别的角色不一样 */
function Advanced({ open: initial, children }: { open: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(initial)
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group/adv">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-body text-subtle transition-colors select-none hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/adv:rotate-90" />
        {t('高级')} · {t('固定用某个 Agent、额外参数')}
      </summary>
      <div className="flex flex-col gap-4 pt-4">{children}</div>
    </details>
  )
}
