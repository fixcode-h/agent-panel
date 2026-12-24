import { useState } from 'react'
import { ChevronDown, Loader2, Shuffle } from 'lucide-react'
import { t } from '@shared/i18n'
import { bareModel } from '@shared/providers/ref'
import type { Task } from '@shared/schema'
import { defaultSettings } from '@shared/settings'
import { useData } from '@/lib/data'
import { runMode, useCliDef } from '@/lib/cli-models'
import { modelEfforts } from '@/lib/cli-style'
import { useRunLabel } from '@/lib/model-name'
import { runOfPick, pickOf, shownRef } from '@/lib/models/chat-run'
import { useModelOptions } from '@/lib/models/choices'
import { retryWithModel } from '@/lib/api-retry'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/menu'
import { ModelListFooter } from '@/components/ui/model-picker'
import { SelectSearchList } from '@/components/ui/select-search'

type RetryTask = Pick<Task, 'id' | 'mode' | 'agentId' | 'cli' | 'model' | 'effort' | 'sessionCli' | 'quotaResume'>
type RetryRole = { id: string; cli: string; model: string; effort: string }

/**
 * 失败后的「换个模型重试」（分析稿 A7）：这一轮因为模型请求失败、CLI 报错停下时，以前只能自己换模型再手动重发。
 * 点开列出全部供应商和登录着的账号的模型（和输入框里的模型选择器同一份）：一家断了，要换的多半是另一家的。
 * 选了就把这个对话的模型改成它，并把失败的那一轮原样重发（和旁边的「重试」同一条路，见 lib/api-retry）。
 * 是用户自己点的，面板不会自己换模型重试（AGENTS.md：错误如实显示、不悄悄重试）。
 * 只给对话用：工作流节点的模型跟着节点的角色和档位，不在这里换
 */
export function RetryModelMenu({
  task,
  agent,
  disabled,
  onDone,
}: {
  task: RetryTask
  /** 对话的角色；不用角色的对话不传 */
  agent?: RetryRole
  disabled?: boolean
  onDone: (task: Task) => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const retry = async (model: string, efforts: string[], cli: string) => {
    setOpen(false)
    setBusy(true)
    try {
      onDone(await retryWithModel(task, { cli, model, efforts }))
    } catch (e) {
      // 重发没发出去：原因照实显示，对话还停在失败上，可以再点
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="rounded-lg"
          disabled={disabled || busy}
          title={t('把这个对话换成别的模型，重新执行最后一条要求')}
          aria-label={t('换个模型重试')}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Shuffle className="h-3.5 w-3.5" />}
          {/* 手机上只留图标：写全了会把左边「现在用的是哪个模型」挤没 */}
          <span className="max-sm:hidden">{t('换个模型重试')}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] max-w-[calc(100vw-24px)] p-1">
        <RetryList task={task} agent={agent} onPick={retry} onLeave={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

/** 列表单独一个组件：点开了才去读各账号的模型 */
function RetryList({
  task,
  agent,
  onPick,
  onLeave,
}: {
  task: RetryTask
  agent?: RetryRole
  onPick: (model: string, efforts: string[], cli: string) => Promise<void>
  onLeave: () => void
}) {
  const settings = useData().settings ?? defaultSettings()
  const label = useRunLabel()
  // 和服务端执行时同一个算法（角色 + 对话自己选的 + 临时改道）：写着的「现在是」才和实际跑的那个对得上
  const run = runOfPick(pickOf(task), agent, settings)
  const def = useCliDef(run.cli || undefined, runMode(run))
  // 没指定模型时 CLI 用它自己的默认模型：那一个也算「正在用的」，不列出来
  const model = run.model || def?.models.find((m) => m.isDefault)?.id || ''
  const current = shownRef({ cli: run.cli, model, effort: '' }, run, model, settings)
  const { options, loading } = useModelOptions({ value: '', keep: run.api ? '' : run.cli })
  const choices = options.filter((o) => o.value !== current && o.tone !== 'bad')
  return (
    <>
      <p className="px-2 pt-1 pb-1.5 text-caption text-subtle">
        {t('现在是 {model}，换成：', {
          model: label({ cli: run.cli, model: model || t('默认模型'), api: run.api, problem: run.problem }),
        })}
      </p>
      <div className="flex max-h-[min(20rem,50vh)] flex-col">
        <SelectSearchList
          options={choices}
          value=""
          label={t('模型')}
          onPick={(ref) => {
            // 原来的思考强度新模型不支持时要清掉：换了一家，拿不准它认哪些，一律回到默认
            const same = def && ref.startsWith(current.slice(0, current.indexOf('::') + 2))
            void onPick(ref, same ? modelEfforts(def, bareModel(ref)).map((e) => e.id) : [], run.cli)
          }}
          footer={<ModelListFooter loading={loading} add onLeave={onLeave} />}
        />
      </div>
    </>
  )
}
