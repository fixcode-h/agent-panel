import { t } from '@shared/i18n'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { useSummaryLayout } from '@/components/summary/use-summary-layout'
import { Group, Row } from './parts'

/**
 * 设置 →「工作总结」（ADR 0101）：日报 / 周报正文怎么拼、提炼完怎么挑、复制成什么、卡片上的代码折不折。
 * 直接存 settings.summary（和报告页复制菜单里的「带关键代码」同一份），默认值是用户看过效果图后定的，每项都能改回老样子
 */
export function SummarySettingsSection() {
  const { layout, save } = useSummaryLayout()
  const toggle = (
    key: 'needCode' | 'approach' | 'progress' | 'keepPlan' | 'selectAll' | 'autoMerge' | 'copyCode',
    title: string,
    desc: string,
    hint?: string,
  ) => (
    <Row title={title} desc={desc} hint={hint}>
      <Switch aria-label={title} checked={layout[key]} onCheckedChange={(v) => void save({ [key]: v })} />
    </Row>
  )
  return (
    <>
      <Group title={t('报告正文')}>
        <Row
          title={t('关键代码位置')}
          desc={t('跟在每条下面，还是统一放到最后的附录')}
          hint={t('跟在条目里时，看一条就能看全思路、做法和代码；放附录时正文更短，条目里写「代码见附 N」。')}
        >
          <Segmented
            label={t('关键代码位置')}
            size="sm"
            value={layout.codePlace}
            onChange={(codePlace) => void save({ codePlace })}
            options={[
              { id: 'inline', label: t('跟在条目里') },
              { id: 'appendix', label: t('最后的附录') },
            ]}
          />
        </Row>
        {toggle('needCode', t('需求带关键代码'), t('关掉时只有修好的问题带代码'))}
        {toggle('approach', t('需求写整体思路'), t('每条需求先用一两句说清整体怎么做'))}
        {toggle('progress', t('写每天进展'), t('合并过的跨天条目按天列一句进展，周报里最常见'))}
        {toggle('keepPlan', t('保留空的计划节'), t('明天计划 / 下周计划没内容时也留一个标题，自己填'))}
      </Group>
      <Group title={t('提炼和挑选')}>
        {toggle(
          'autoMerge',
          t('自动合并同一件事'),
          t('同一需求、同一单子、同一标题的条目合成一条'),
          t('按主题、单子、标题认同一件事；合并过的卡片上能「拆开」还原。'),
        )}
        {toggle('selectAll', t('提炼后默认全选'), t('不要的取消勾选；关掉时一条都不预先勾'))}
      </Group>
      <Group title={t('复制和查看')}>
        <Row title={t('复制默认格式')} desc={t('报告页「复制」按钮复制成什么')}>
          <Segmented
            label={t('复制默认格式')}
            size="sm"
            value={layout.copyFormat}
            onChange={(copyFormat) => void save({ copyFormat })}
            options={[
              { id: 'text', label: t('纯文本') },
              { id: 'md', label: 'Markdown' },
            ]}
          />
        </Row>
        {toggle('copyCode', t('复制时带关键代码'), t('报告页复制菜单里的「带关键代码」也改这一项'))}
        <Row title={t('代码超过几行折叠')} desc={t('卡片上的关键代码，0 表示不折叠')}>
          <Input
            type="number"
            min={0}
            max={200}
            aria-label={t('代码超过几行折叠')}
            value={layout.codeFold}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value))
              if (Number.isFinite(n) && n >= 0 && n <= 200) void save({ codeFold: n })
            }}
            className="h-8 w-20 text-body"
          />
        </Row>
      </Group>
    </>
  )
}
