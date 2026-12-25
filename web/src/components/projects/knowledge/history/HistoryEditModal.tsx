import { useState } from 'react'
import { t } from '@shared/i18n'
import { editProblems, type HistoryEdit, type HistoryItem } from '@shared/knowledge/history/types'
import { splitList } from '../split-list'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'

/** 记之前改写法：一句话的规则、怎么做、什么时候提醒。原话改不了，那是用户当时说的 */
export function HistoryEditModal({
  item,
  onClose,
  onSave,
}: {
  item: HistoryItem
  onClose: () => void
  /** 存成了返回 true：弹窗才关，没存成的留着用户写的 */
  onSave: (e: HistoryEdit) => Promise<boolean>
}) {
  const fact = item.kind === 'fact'
  const [title, setTitle] = useState(item.title)
  const [rule, setRule] = useState(item.rule)
  const [paths, setPaths] = useState(item.paths.join(', '))
  const [commands, setCommands] = useState(item.commands.join(', '))
  const [keywords, setKeywords] = useState(item.keywords.join(', '))
  const [busy, setBusy] = useState(false)
  // 只交改动过的那几栏：没动过的一起交，「文件不在了」这类提示就被当成改好了，以后合并时也不再跟着更新
  const moved = (now: string, was: string[]) => now !== was.join(', ')
  const edit: HistoryEdit = {
    ...(title.trim() !== item.title && { title: title.trim() }),
    ...(rule.trim() !== item.rule && { rule: rule.trim() }),
    ...(moved(paths, item.paths) && { paths: splitList(paths) }),
    ...(moved(commands, item.commands) && { commands: splitList(commands) }),
    ...(moved(keywords, item.keywords) && { keywords: splitList(keywords) }),
  }
  const problems = editProblems(edit, fact)
  const save = async () => {
    if (busy || problems.length) return
    if (!Object.keys(edit).length) return onClose()
    setBusy(true)
    const ok = await onSave(edit)
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={fact ? t('改这条经验') : t('改这条教训')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button disabled={busy || !!problems.length} onClick={() => void save()}>
            {t('保存')}
          </Button>
        </>
      }
    >
      <Field label={fact ? t('标题') : t('规则')} hint={fact ? undefined : t('一句话写清以后该怎么做')}>
        <Input value={title} maxLength={fact ? 60 : 120} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t('说明')}>
        <Textarea rows={3} value={rule} maxLength={fact ? 300 : 1500} onChange={(e) => setRule(e.target.value)} />
      </Field>
      <Field
        label={fact ? t('位置') : t('改哪些文件时提醒')}
        hint={
          fact
            ? t('相对项目根，逗号分隔')
            : t('相对项目根，可以写到目录，逗号分隔；和下面的命令都空着时，每个新对话开头提醒')
        }
      >
        <Input className="font-mono text-xs" value={paths} onChange={(e) => setPaths(e.target.value)} />
      </Field>
      {fact ? (
        <Field label={t('关键词')} hint={t('你的说法和代码里的叫法都写上，逗号分隔；Agent 按它查')}>
          <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} />
        </Field>
      ) : (
        <Field
          label={t('跑哪些命令前提醒')}
          hint={t('只在跑某个命令时才用得上的才写，写到子命令（git commit，不是 git），逗号分隔')}
        >
          <Input className="font-mono text-xs" value={commands} onChange={(e) => setCommands(e.target.value)} />
        </Field>
      )}
      {problems.length > 0 && <p className="text-footnote text-danger">{problems.join(t('；'))}</p>}
    </Modal>
  )
}
